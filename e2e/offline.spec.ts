// Offline use (ADR 46): after a first visit the service worker has the page and the engine, so the site
// opens and converts with no network; and it only ever touches what it should.

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import brand from '../brand.json' with { type: 'json' };
import { RUNTIME_CACHE, SHELL_PREFIX } from '../apps/web/sw/rules';
import { convert, makeScannedPdf } from './fixtures';

const DIST = join(import.meta.dirname, '../apps/web/dist');
const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
};

/**
 * The built site on a port of its own, whose worker script can be swapped for one with another version:
 * the only way to see a real update, as the preview server under test always serves the same build.
 */
async function serveBuild() {
  let version: string | null = null;
  const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    const file = join(DIST, normalize(path === '/' ? '/index.html' : path));
    try {
      if (!file.startsWith(DIST)) throw new Error('outside the build');
      let body = await readFile(file);
      if (path === '/sw.js' && version)
        body = Buffer.from(body.toString().replace(/version:`[0-9a-f]+`/, `version:\`${version}\``));
      response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `http://localhost:${port}/`,
    deploy: (next: string) => (version = next),
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}

/** Wait until the worker controls the page and has kept the engine scripts the idle preload fetched. */
async function waitUntilReadyOffline(page: Page): Promise<void> {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), { timeout: 60_000 })
    .toBe(true);
  await expect
    .poll(
      () =>
        page.evaluate(async (name) => {
          const kept = (await (await caches.open(name)).keys()).map((request) => request.url);
          return ['/worker.min.js', '/pdf.worker.min.mjs', '.wasm.js'].map((part) =>
            kept.some((url) => url.endsWith(part)),
          );
        }, RUNTIME_CACHE),
      { timeout: 60_000 },
    )
    .toEqual([true, true, true]);
  // The default language is kept by core, in its own cache, once verified.
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const name = (await caches.keys()).find((key) => key.startsWith('tessdata_fast-'));
        return name ? (await (await caches.open(name)).keys()).length : 0;
      }),
    )
    .toBeGreaterThan(0);
}

test('after a first visit it opens and converts a PDF with no network', async ({ page, context }) => {
  test.slow(); // a first visit downloads the engine, then a real job runs
  await page.goto('/');
  await waitUntilReadyOffline(page);

  await context.setOffline(true);
  // Offline for real: a file the worker leaves alone cannot be fetched.
  expect(
    await page.evaluate(() =>
      fetch('/robots.txt').then(
        () => 'online',
        () => 'offline',
      ),
    ),
  ).toBe('offline');
  // The network is down, so the page can only have come from the worker's stored copy.
  expect((await page.reload())?.fromServiceWorker()).toBe(true);
  await expect(page).toHaveTitle(new RegExp(`^${brand.name} - `)); // the page's own title (ADR 48)
  await expect(page.locator('#drop')).toBeVisible();

  const pdf = await makeScannedPdf(page, [{ lines: ['The quick brown fox jumps over the lazy dog.'] }]);
  await page.setInputFiles('#file', {
    name: 'offline.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(pdf),
  });
  await convert(page);
  await expect(page.locator('.job.done')).toContainText('Done - 1 page', { timeout: 120_000 });

  const [searchable] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: /searchable pdf/i }).click(),
  ]);
  expect((await readFile(await searchable.path())).subarray(0, 5).toString()).toBe('%PDF-');
  const [text] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: /text file/i }).click(),
  ]);
  expect((await readFile(await text.path())).toString()).toContain('quick brown fox');
});

test('after a first visit it removes the password of a PDF with no network (ADR 82)', async ({
  page,
  context,
}) => {
  test.slow(); // a first visit stores the page and the engine
  await page.goto('/');
  await waitUntilReadyOffline(page);
  await context.setOffline(true);
  expect((await page.reload())?.fromServiceWorker()).toBe(true);

  await page.setInputFiles('#file', {
    name: 'statement.pdf',
    mimeType: 'application/pdf',
    buffer: await readFile(
      join(import.meta.dirname, '../packages/core/test/fixtures/encrypted/user-aes-256.pdf'),
    ),
  });
  const field = page.getByLabel('Password for statement.pdf');
  await field.fill('user');
  await field.press('Enter');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download without password' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('statement-no-password.pdf');
  // pdf-lib refuses a file that is still encrypted.
  const saved = await PDFDocument.load(await readFile(await download.path()));
  expect(saved.getPageCount()).toBe(1);
});

test('a browser set to save data does not store the site for offline use (ADR 46)', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'connection', { value: { saveData: true }, configurable: true });
  });
  await page.goto('/');
  // The worker is registered when the page is idle, or 4 seconds after it has loaded at the latest.
  await page.waitForTimeout(6000);
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
});

test('the worker never answers the usage beacon, language models or other hosts', async ({ page }) => {
  await page.goto('/');
  await waitUntilReadyOffline(page);

  const answered: string[] = [];
  page.on('response', (response) => {
    if (response.fromServiceWorker()) answered.push(new URL(response.url()).pathname);
  });
  const beacon = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/event');
  await page.evaluate(() => navigator.sendBeacon('/api/event', JSON.stringify({ outcome: 'done' })));
  expect((await beacon).fromServiceWorker()).toBe(false);
  // A model is core's to keep (verified, in its own cache): fetched through, never stored by the worker.
  const model = await page.evaluate(async () => {
    const url = performance.getEntriesByType('resource').find((e) => e.name.endsWith('/eng.traineddata.gz'));
    return url?.name ?? '';
  });
  expect(model).toContain('/lib/tessdata_fast@');
  await page.evaluate((url) => fetch(url).then((r) => r.arrayBuffer()), model);
  // Another origin (a jsDelivr model, say) goes straight to the network, answered here by the test.
  const cdn = 'https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@0/chr.traineddata';
  await page.route(cdn, (route) => route.fulfill({ body: 'model' }));
  const cdnResponse = page.waitForResponse(cdn);
  await page.evaluate((url) => fetch(url).then((r) => r.text()), cdn);
  expect((await cdnResponse).fromServiceWorker()).toBe(false);

  expect(answered.filter((path) => path === '/api/event' || path.endsWith('.traineddata.gz'))).toEqual([]);
  const stored = await page.evaluate(async () => {
    const urls: string[] = [];
    for (const name of await caches.keys())
      for (const request of await (await caches.open(name)).keys()) urls.push(`${name} ${request.url}`);
    return urls;
  });
  expect(stored.filter((entry) => entry.includes('/api/'))).toEqual([]);
  expect(stored.filter((entry) => entry.startsWith('app-') && entry.includes('traineddata'))).toEqual([]);
});

let closeSite: (() => Promise<unknown>) | undefined;
test.afterEach(async () => closeSite?.());

test("an update waits for the open tab; its activation clears only the worker's own old caches", async ({
  page,
  context,
}) => {
  test.slow();
  const site = await serveBuild();
  closeSite = site.close;
  await page.goto(site.url);
  await waitUntilReadyOffline(page);
  const keys = (target: Page) => target.evaluate(() => caches.keys());
  const oldShell = (await keys(page)).find((name) => name.startsWith(SHELL_PREFIX)) ?? '';
  expect(oldShell).not.toBe('');

  // Stand-ins for what an earlier build, core and someone else's code leave in the same storage.
  await page.evaluate(
    async ([shell, runtime]) => {
      const put = async (name: string, path: string) =>
        (await caches.open(name)).put(path, new Response('x'));
      await put(`${shell}0000000000aa`, '/old');
      await put('tessdata_fast-000000000000', '/model');
      await put('someone-elses-cache', '/theirs');
      await put(runtime!, '/assets/index-oldbuild.js');
    },
    [SHELL_PREFIX, RUNTIME_CACHE],
  );

  // A deploy: the same worker with another version, so the browser sees an update.
  const next = `${SHELL_PREFIX}ffffffffffff`;
  site.deploy('ffffffffffff');
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.update());
  await expect.poll(async () => (await keys(page)).includes(next), { timeout: 30_000 }).toBe(true);
  // Installed, but waiting: nothing the open tab may still fetch has been taken away from it.
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        return [registration?.waiting?.state, registration?.active?.state];
      }),
    )
    .toEqual(['installed', 'activated']);
  expect(await keys(page)).toContain(oldShell);

  // Once no tab uses the old worker, the new one activates and cleans up.
  await page.close();
  const fresh = await context.newPage();
  await fresh.goto(site.url);
  await expect.poll(async () => (await keys(fresh)).includes(oldShell), { timeout: 30_000 }).toBe(false);
  expect(await keys(fresh)).toEqual(
    expect.arrayContaining([next, 'tessdata_fast-000000000000', 'someone-elses-cache', RUNTIME_CACHE]),
  );
  expect(await keys(fresh)).not.toContain(`${SHELL_PREFIX}0000000000aa`);
  const runtime = await fresh.evaluate(async (name) => {
    const paths = (await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname);
    return {
      oldChunk: paths.includes('/assets/index-oldbuild.js'),
      engine: paths.some((path) => path.endsWith('.wasm.js')),
    };
  }, RUNTIME_CACHE);
  expect(runtime).toEqual({ oldChunk: false, engine: true });
});

test('a PDF opened from the file manager arrives as a dropped one does', async ({ page }) => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  const base64 = Buffer.from(await doc.save()).toString('base64');
  // Playwright cannot launch an installed app, so stand in for the browser's launchQueue: it hands the
  // consumer the handles of what the OS opened, once, after the page has set its consumer.
  await page.addInitScript((pdf) => {
    // Chromium has its own launchQueue, which a plain assignment cannot replace.
    const launchQueue = {
      setConsumer(consumer: (params: { files: unknown[] }) => void) {
        const bytes = Uint8Array.from(atob(pdf), (char) => char.charCodeAt(0));
        const file = {
          getFile: async () => new File([bytes], 'from-file-manager.pdf', { type: 'application/pdf' }),
        };
        const moved = { getFile: () => Promise.reject(new DOMException('moved', 'NotFoundError')) };
        setTimeout(() => {
          consumer({ files: [] }); // a launch without files is ignored
          consumer({ files: [file, moved] });
        }, 200);
      },
    };
    Object.defineProperty(window, 'launchQueue', { value: launchQueue, configurable: true });
  }, base64);
  await page.goto('/');
  // One card, waiting to be converted, announced to screen readers: as after a drop.
  await expect(page.locator('.job')).toHaveCount(1);
  await expect(page.locator('.job.ready')).toContainText('from-file-manager.pdf');
  await expect(page.locator('#added-note')).toHaveText('Added from-file-manager.pdf.');
});
