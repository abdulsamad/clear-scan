import { defineConfig, devices } from '@playwright/test';

// Accuracy benchmark. Always one pinned browser (Playwright's bundled Chromium at the exact
// @playwright/test version in package.json): OCR output depends on how the browser rasterises
// scans (docs/adr/0003), so mixing browsers would make scores drift.
const port = 5175;

export default defineConfig({
  testDir: '.',
  testMatch: '*.bench.ts',
  timeout: 3 * 60 * 60_000,
  workers: 1,
  reporter: 'list',
  use: { ...devices['Desktop Chrome'], baseURL: `http://localhost:${port}` },
  webServer: {
    command: `pnpm --filter web dev --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    reuseExistingServer: true,
  },
  projects: [{ name: 'chromium' }],
});
