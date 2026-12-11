import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests against a running ChatHound (CI starts one with fake external
 * services and an empty database). Locally: start the API with
 * CHATHOUND_FAKE_EXTERNAL=1 on a throwaway database, then
 *   E2E_BASE_URL=http://localhost:3300 pnpm --filter @chathound/e2e test
 */
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3300',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'en-US',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 },
        // The test store page is served by request interception; Chrome's local-network checks would
        // block it from loading the widget off localhost (never the case for a real store).
        launchOptions: { args: ['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessRespectPreflightResults,BlockInsecurePrivateNetworkRequests'] },
        ...(process.env.PW_CHANNEL && { channel: process.env.PW_CHANNEL }) } }],
});
