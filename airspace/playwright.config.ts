import { defineConfig, devices } from '@playwright/test';

// Browser smoke test of the real page (docs/) with the airspace layer.
// ?engine=maplibre avoids spending Mapbox map loads in CI. No Worker → demo flights.
export default defineConfig({
  testDir: './e2e',
  timeout: 150_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: 'http://127.0.0.1:8000',
    viewport: { width: 1100, height: 720 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1100, height: 720 } } }],
  webServer: {
    command: 'node ../scripts/serve.mjs',
    url: 'http://127.0.0.1:8000',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
