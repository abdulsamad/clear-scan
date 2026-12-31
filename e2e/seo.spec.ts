// Search and sharing (ADR 48): the head agrees with brand.json, the structured data parses, the sitemap
// and robots.txt are served, the Questions section works from the keyboard, and none of it trips the
// production CSP. The real 404 status is Cloudflare's doing and cannot be tested through `vite preview`.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const dist = join(import.meta.dirname, '../apps/web/dist');
const brand = JSON.parse(readFileSync(join(import.meta.dirname, '../brand.json'), 'utf8')) as {
  name: string;
  description: string;
  author: string;
  repoUrl: string;
  siteUrl: string;
};

/** Apply the production Content-Security-Policy (from the built _headers file) to page loads. */
async function withProductionCsp(page: Page) {
  const headers = readFileSync(join(dist, '_headers'), 'utf8');
  const csp = headers.match(/Content-Security-Policy: (.+)/)?.[1];
  if (!csp || csp.includes('%')) throw new Error('built _headers has no filled-in CSP');
  await page.route('**/*', async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback();
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': csp } });
  });
}

const content = (page: Page, selector: string) => page.locator(selector).getAttribute('content');

test('the title, description, canonical link and og tags agree with brand.json', async ({ page }) => {
  await page.goto('/');
  const title = await page.title();
  expect(title.startsWith(brand.name)).toBe(true);
  expect(title.length).toBeLessThanOrEqual(60);
  expect(await content(page, 'meta[name="description"]')).toBe(brand.description);
  expect(await page.locator('link[rel="canonical"]').getAttribute('href')).toBe(`${brand.siteUrl}/`);
  expect(await content(page, 'meta[property="og:url"]')).toBe(`${brand.siteUrl}/`);
  expect(await content(page, 'meta[property="og:title"]')).toBe(title);
  expect(await content(page, 'meta[property="og:description"]')).toBe(brand.description);
  expect(await content(page, 'meta[property="og:site_name"]')).toBe(brand.name);
  expect(await content(page, 'meta[property="og:locale"]')).toBe('en_US');
  expect(await content(page, 'meta[property="og:image"]')).toBe(`${brand.siteUrl}/social.png`);
});

test('the JSON-LD block parses as a WebApplication from brand.json', async ({ page }) => {
  await page.goto('/');
  const blocks = await page.locator('script[type="application/ld+json"]').allTextContents();
  expect(blocks).toHaveLength(1);
  const data = JSON.parse(blocks[0] ?? '');
  expect(data['@context']).toBe('https://schema.org');
  expect(data['@type']).toBe('WebApplication');
  expect(data.name).toBe(brand.name);
  expect(data.url).toBe(`${brand.siteUrl}/`);
  expect(data.description).toBe(brand.description);
  expect(data.author).toEqual({ '@type': 'Person', name: brand.author });
  expect(data.offers.price).toBe('0');
  expect(data.sameAs).toEqual([brand.repoUrl]);
});

test('robots.txt and sitemap.xml are served with the site address in them', async ({ request }) => {
  const robots = await request.get('/robots.txt');
  expect(robots.status()).toBe(200);
  expect(robots.headers()['content-type']).toContain('text/plain');
  const lines = (await robots.text()).split('\n');
  expect(lines).toContain('User-agent: *');
  expect(lines).toContain('Allow: /');
  expect(lines).toContain(`Sitemap: ${brand.siteUrl}/sitemap.xml`);

  const sitemap = await request.get('/sitemap.xml');
  expect(sitemap.status()).toBe(200);
  expect(sitemap.headers()['content-type']).toContain('xml');
  const xml = await sitemap.text();
  expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
  expect(xml).toContain(`<loc>${brand.siteUrl}/</loc>`);
  expect(xml).not.toContain('lastmod');
});

test('the questions start below the first screen, whatever its size (ADR 61)', async ({ page }) => {
  await page.goto('/');
  const faq = page.getByRole('region', { name: 'Questions' });
  const sizes = [
    [390, 844], // phone
    [820, 1180], // tablet
    [1280, 720],
    [1440, 900],
    [1920, 1080],
    [2560, 1440],
  ] as const;
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    const top = await faq.evaluate((el) => el.getBoundingClientRect().top);
    expect(top, `${width} x ${height}`).toBeGreaterThanOrEqual(height);
    // Below it, not far below: the drop zone and the facts are all on the first screen but a phone's.
    if (width < 561) continue;
    const facts = await page.locator('.facts').evaluate((el) => el.getBoundingClientRect().bottom);
    expect(facts, `facts at ${width} x ${height}`).toBeLessThanOrEqual(height - 40);
    // The drop zone's panel stays clearly wider than it is tall.
    const shape = await page.locator('.first-screen > .panel').evaluate((el) => {
      const box = el.getBoundingClientRect();
      return box.width / box.height;
    });
    expect(shape, `panel at ${width} x ${height}`).toBeGreaterThan(1.3);
    // The three facts are centred as a group: as much room to their left as to their right.
    const offset = await page.locator('.facts').evaluate((el) => {
      const row = el.getBoundingClientRect();
      const left = (el.firstElementChild?.getBoundingClientRect().left ?? 0) - row.left;
      const right = row.right - (el.lastElementChild?.getBoundingClientRect().right ?? 0);
      return Math.abs(left - right);
    });
    expect(offset, `facts off centre at ${width} x ${height}`).toBeLessThanOrEqual(1);
  }
});

test('the Questions section opens from the keyboard and shows its answer', async ({ page }) => {
  await page.goto('/');
  const faq = page.getByRole('region', { name: 'Questions' });
  await expect(faq.getByRole('heading', { level: 2, name: 'Questions' })).toBeVisible();
  const items = faq.locator('details');
  expect(await items.count()).toBeGreaterThanOrEqual(6);
  // It sits below the files list, so it never pushes the drop zone down.
  const faqTop = (await faq.boundingBox())?.y ?? 0;
  const dropBottom = await page.locator('#drop').evaluate((el) => el.getBoundingClientRect().bottom);
  expect(faqTop).toBeGreaterThan(dropBottom);

  const first = items.first();
  const answer = first.locator('p');
  await expect(answer).toBeHidden();
  await first.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(first).toHaveAttribute('open', '');
  await expect(answer).toBeVisible();
  // It grows and fades in (ADR 55), and ends fully shown: opaque, and nothing of it clipped.
  const box = first.locator('.answer');
  await expect(box).toHaveCSS('opacity', '1');
  await expect
    .poll(() =>
      box.evaluate((el) => {
        const last = el.lastElementChild?.getBoundingClientRect().bottom ?? 0;
        return Math.round(el.getBoundingClientRect().bottom - last);
      }),
    )
    .toBe(0);
  await page.keyboard.press('Enter');
  await expect(first).not.toHaveAttribute('open', '');
  await expect(answer).toBeHidden();
});

test('the page loads under the production CSP with no violations and no console errors', async ({ page }) => {
  await withProductionCsp(page);
  const problems: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console: ${message.text()}`);
  });
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  await page.addInitScript(() => {
    (window as unknown as { __violations: string[] }).__violations = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      (window as unknown as { __violations: string[] }).__violations.push(
        `${event.violatedDirective} ${event.blockedURI}`,
      );
    });
  });
  const response = await page.goto('/');
  expect(response?.headers()['content-security-policy']).toContain("script-src 'self'");
  await page.waitForLoadState('load');
  await page.waitForTimeout(2_000); // the idle preload of the engine and default language runs now
  const violations = await page.evaluate(
    () => (window as unknown as { __violations: string[] }).__violations,
  );
  expect(violations).toEqual([]);
  expect(problems).toEqual([]);
  // The data block really is on the page the policy was applied to.
  await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(1);
});

test('dist has a 404 page that is noindex, links home, has no script and has no JSON-LD', () => {
  const html = readFileSync(join(dist, '404.html'), 'utf8');
  expect(html).toMatch(/<meta name="robots" content="noindex"/);
  expect(html).toMatch(/<a class="btn primary" href="\/">/);
  expect(html).toContain(`Go to ${brand.name}`);
  expect(html).not.toMatch(/<script/);
  expect(html).not.toContain('ld+json');
  // Stylesheets and icons are absolute: the page answers at any path.
  for (const [, href] of html.matchAll(/<link[^>]+href="([^"]+)"/g)) expect(href).toMatch(/^\//);
});

test('every page is in Inter, preloaded once from this site under the production CSP (ADR 73)', async ({
  page,
}) => {
  await withProductionCsp(page);
  const problems: string[] = [];
  page.on('console', (message) => {
    if (/Content.Security.Policy|preload/i.test(message.text())) problems.push(message.text());
  });
  let fonts: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'font' || /\.woff2?(\?|$)/.test(request.url())) fonts.push(request.url());
  });
  for (const path of ['/', '/ocr-hindi-pdf/', '/404.html']) {
    fonts = [];
    await page.goto(path);
    await page.evaluate(() => document.fonts.ready);
    const inter = await page.evaluate(() =>
      [...document.fonts]
        .filter((f) => /^.?Inter.?$/.test(f.family) && f.status === 'loaded')
        .map((f) => f.weight),
    );
    expect(inter, path).toEqual(['100 900']); // the Latin file, not the further letters
    await expect(page.locator('body')).toHaveCSS('font-family', /^"?Inter"?,/);
    const { origin } = new URL(page.url());
    expect([...new Set(fonts)], path).toEqual([
      expect.stringMatching(new RegExp(`^${origin}/assets/inter-latin-[\\w-]+\\.woff2$`)),
    ]);
  }
  expect(problems).toEqual([]);
});
