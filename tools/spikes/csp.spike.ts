import { createHash } from 'node:crypto';
import { test } from '@playwright/test';
import manifest from '../../packages/core/src/langs/manifest.json' with { type: 'json' };
import { record } from './record';

// The planned policy for M3: the only outside origin allowed is one folder of jsDelivr,
// pinned to the tessdata_fast commit.
const MODEL_BASE = `https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@${manifest.commit}/`;
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval' blob:",
  "worker-src 'self' blob:",
  `connect-src 'self' blob: data: ${MODEL_BASE}`,
  "style-src 'self' 'unsafe-inline'",
].join('; ');

let integrity = '';
test.beforeAll(async () => {
  const bytes = new Uint8Array(await (await fetch(`${MODEL_BASE}fra.traineddata`)).arrayBuffer());
  integrity = `sha256-${createHash('sha256').update(bytes).digest('base64')}`;
});

test('path-scoped CSP with integrity-checked model fetch', async ({ page, browserName }) => {
  await page.route('**/spikes/csp.html', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': CSP } });
  });
  await page.goto('/spikes/csp.html');
  const result = await page.evaluate(
    ([allowed, sri, otherPath, otherHost]) =>
      window.spike.run?.(allowed as never, sri as never, otherPath as never, otherHost as never),
    [
      `${MODEL_BASE}fra.traineddata`,
      integrity,
      'https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/package.json',
      'https://example.com/',
    ],
  );
  record('csp', browserName, result);
});
