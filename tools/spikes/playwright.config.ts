import { defineConfig, devices } from '@playwright/test';

// M0 spikes: measurements, not tests. Run one with e.g.
//   pnpm exec playwright test -c tools/spikes resume
// Spikes that need a real scanned PDF read its path from SPIKE_PDF (never committed).
const port = 5174;

export default defineConfig({
  testDir: '.',
  testMatch: '*.spike.ts',
  timeout: 60 * 60_000,
  workers: 1,
  reporter: 'list',
  use: { baseURL: `http://localhost:${port}` },
  webServer: {
    command: `pnpm --filter web dev --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    reuseExistingServer: true,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
});
