// The guides (ADR 54): each page names itself to search engines and to sharing, loads under the production CSP with
// only the theme (ADR 56) and page view (ADR 76) scripts, links only to pages that answer, and the Hindi guide's
// button opens the tool with Hindi chosen for that visit only.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { PAGES } from '../apps/web/vite/pages.ts';

const dist = join(import.meta.dirname, '../apps/web/dist');
const brand = JSON.parse(readFileSync(join(import.meta.dirname, '../brand.json'), 'utf8')) as {
  name: string;
  siteUrl: string;
};
const guides = PAGES.filter((path) => path !== '/');

/** The production Content-Security-Policy (from the built _headers file), applied to page loads. */
async function withProductionCsp(page: Page) {
  const csp = readFileSync(join(dist, '_headers'), 'utf8').match(/Content-Security-Policy: (.+)/)?.[1];
  if (!csp || csp.includes('%')) throw new Error('built _headers has no filled-in CSP');
  await page.route('**/*', async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback();
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': csp } });
  });
}

const content = (page: Page, selector: string) => page.locator(selector).getAttribute('content');

for (const path of guides) {
  test(`${path} names itself, has only its own scripts, and loads under the CSP without errors`, async ({
    page,
  }) => {
    await withProductionCsp(page);
    const problems: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(`console: ${message.text()}`);
    });
    page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (event) => {
        console.error(`CSP: ${event.violatedDirective} ${event.blockedURI}`);
      });
    });
    expect((await page.goto(path))?.status()).toBe(200);

    const title = await page.title();
    expect(title).toContain(brand.name);
    expect(title.length).toBeLessThanOrEqual(65);
    const description = await content(page, 'meta[name="description"]');
    expect(description?.length).toBeLessThanOrEqual(160);
    expect(await page.locator('link[rel="canonical"]').getAttribute('href')).toBe(`${brand.siteUrl}${path}`);
    expect(await content(page, 'meta[property="og:url"]')).toBe(`${brand.siteUrl}${path}`);
    expect(await content(page, 'meta[property="og:title"]')).toBe(title);
    expect(await content(page, 'meta[property="og:description"]')).toBe(description);
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    // The theme (ADR 56) and the page view count (ADR 76), and not the tool's code.
    const scripts = await page
      .locator('script')
      .evaluateAll((all) =>
        all.map((script) => script.getAttribute('src')?.replace(/-[\w-]{8}\.js$/, '') ?? 'inline'),
      );
    expect(scripts.sort()).toEqual(['/assets/guide', '/assets/theme', '/outside.js', '/theme-boot.js']);
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
    // The footer says which guide this is.
    const current = page.getByRole('navigation', { name: 'Guides' }).locator('[aria-current="page"]');
    await expect(current).toHaveAttribute('href', path);

    await page.waitForLoadState('load');
    expect(problems).toEqual([]);
  });
}

for (const path of guides) {
  test(`${path} fits a phone, and has its example beside the headline on a desktop (ADR 62)`, async ({
    page,
  }) => {
    await page.goto(path);
    const demo = page.locator('.demo');
    for (const [width, height] of [
      [320, 640],
      [390, 844],
      [820, 1180],
      [1024, 768],
      [1440, 900],
    ] as const) {
      await page.setViewportSize({ width, height });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      expect(overflow, `sideways scroll at ${width}`).toBeLessThanOrEqual(0);
      const intro = await page.locator('.intro').boundingBox();
      const example = await demo.boundingBox();
      if (!intro || !example) throw new Error('the opening is missing a part');
      if (width < 1024) expect(example.y).toBeGreaterThanOrEqual(intro.y + intro.height);
      else expect(example.x).toBeGreaterThanOrEqual(intro.x + intro.width);
    }
    // For the eye only: the text says the same.
    await expect(demo).toHaveAttribute('aria-hidden', 'true');
    await expect(demo.locator('a, button, input')).toHaveCount(0);
  });
}

test('every link from one page of the site to another opens that page', async ({ page, request }) => {
  const checked = new Set<string>();
  const fromHome = new Set<string>();
  for (const path of PAGES) {
    await page.goto(path);
    const hrefs = await page
      .locator('a[href^="/"]')
      .evaluateAll((links) => links.map((a) => a.getAttribute('href')));
    for (const href of hrefs) {
      if (!href) continue;
      if (path === '/') fromHome.add(href);
      if (checked.has(href)) continue;
      checked.add(href);
      const response = await request.get(href);
      expect(response.status(), `${href} on ${path}`).toBe(200);
      // The preview server answers any unknown address with the home page, so check it is the page meant.
      const canonical = /<link\s+rel="canonical"\s+href="([^"]+)"/.exec(await response.text())?.[1];
      expect(canonical, `${href} on ${path}`).toBe(brand.siteUrl + new URL(href, brand.siteUrl).pathname);
    }
  }
  for (const path of guides) expect(fromHome, 'every guide is linked from the home page').toContain(path);
});

test('the sitemap lists every page', async ({ request }) => {
  const xml = await (await request.get('/sitemap.xml')).text();
  for (const path of PAGES) expect(xml).toContain(`<loc>${brand.siteUrl}${path}</loc>`);
});

test("the Hindi guide's button opens the tool with Hindi and English, for that visit only", async ({
  page,
}) => {
  await page.goto('/ocr-hindi-pdf/');
  await page;
  const button = page.getByRole('link', { name: `Open ${brand.name} with Hindi` }).first();
  await expect(button).toHaveAttribute('href', '/?lang=hin,eng');
  await button.click();
  await expect(page.locator('#langs-chosen')).toHaveText(/Hindi/);
  await expect(page.locator('#langs-chosen')).toHaveText(/English/);
  // Read once, then gone from the address.
  await expect(page).toHaveURL(/\/$/);

  // Not remembered: a reload, or the next visit, has the visitor's own choice (here, the default).
  await page.reload();
  await expect(page.locator('#langs-chosen')).toHaveText('English');
});
