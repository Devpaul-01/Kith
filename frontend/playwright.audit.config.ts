import { defineConfig, devices } from '@playwright/test';

// Production-readiness audit suite (see KITH_PRODUCTION_READINESS_AUDIT.md).
// Runs against an already-running local stack (backend :3000, frontend :5173,
// Supabase-compatible gateway :54321, Postgres :5432). Seeding goes through
// the real API; persisted state is verified straight from Postgres.
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;

export default defineConfig({
  testDir: './e2e-audit',
  outputDir: '../audit-evidence/playwright/test-results',
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  reporter: [
    ['list'],
    ['json', { outputFile: '../audit-evidence/playwright/results.json' }],
    ['html', { open: 'never', outputFolder: '../audit-evidence/playwright/html-report' }],
  ],
  use: {
    baseURL: process.env.E2E_BASE_URL || 'http://localhost:5173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    launchOptions: executablePath ? { executablePath } : {},
  },
  projects: [{ name: 'desktop-chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 860 } } }],
});
