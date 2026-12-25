import { defineConfig, devices } from '@playwright/test';

// Groups audit suite. Needs the local stack from docs/e2e-local-setup.md:
// @supabase/lite (:54321), Redis, the API (:3000) and the frontend (:5173).
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;

export default defineConfig({
  testDir: './e2e-audit-groups',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: { baseURL: process.env.E2E_BASE_URL || 'http://localhost:5173', video: 'off' },
  projects: [{
    name: 'chromium',
    use: {
      ...devices['Desktop Chrome'],
      launchOptions: executablePath ? { executablePath, args: ['--no-sandbox', '--disable-setuid-sandbox'] } : {},
    },
  }],
});
