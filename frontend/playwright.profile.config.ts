import { createHmac } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';

// Browser tests for Profile Settings against the REAL frontend, REAL API, REAL Postgres
// (via PostgREST) and a LOCAL STAND-IN for Supabase Auth/Storage. See e2e-profile/README.md.
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;

// Test-only service key, shared by the API and PostgREST (the stand-in holds the same secret).
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const unsigned = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ role: 'postgres' })}`;
const serviceKey = `${unsigned}.${createHmac('sha256', 'e2e-only-jwt-secret-at-least-32-characters').update(unsigned).digest('base64url')}`;

export default defineConfig({
  testDir: './e2e-profile',
  testMatch: '*.spec.ts',
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list']],
  expect: { timeout: 10_000 },
  outputDir: 'test-results/profile',
  use: {
    baseURL: 'http://localhost:5173',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [{
    name: 'chromium',
    use: {
      ...devices['Desktop Chrome'],
      launchOptions: executablePath ? { executablePath, args: ['--no-sandbox', '--disable-setuid-sandbox'] } : {},
    },
  }],
  webServer: [
    { command: 'node e2e-profile/harness/supabase-standin.cjs', url: 'http://localhost:3001/__test__/health', reuseExistingServer: false, timeout: 60_000 },
    {
      command: 'node src/server.js', cwd: '../backend', url: 'http://localhost:3000/health', reuseExistingServer: false, timeout: 60_000,
      env: {
        NODE_ENV: 'test', PORT: '3000', LOG_LEVEL: 'error', FRONTEND_URL: 'http://localhost:5173', API_BASE_URL: 'http://localhost:3000',
        SUPABASE_URL: 'http://localhost:3001', SUPABASE_SERVICE_ROLE_KEY: serviceKey, SUPABASE_ANON_KEY: serviceKey,
        REDIS_URL: process.env.E2E_REDIS_URL || 'redis://localhost:6379/3', JWT_SECRET: 'e2e-only', STORAGE_BUCKET_NAME: 'kith-files-e2e',
        FILE_VERIFICATION_ENABLED: 'true', SENTRY_DSN: '', FIREBASE_SERVICE_ACCOUNT: '', RESEND_API_KEY: 're_e2e_dummy', EMAIL_FROM: 'e2e@example.test',
      },
    },
    {
      command: 'npx vite build --outDir dist-e2e && npx vite preview --outDir dist-e2e --port 5173 --strictPort', url: 'http://localhost:5173', reuseExistingServer: false, timeout: 120_000,
      env: { VITE_API_BASE_URL: 'http://localhost:3000', VITE_SUPABASE_URL: 'http://localhost:3001' },
    },
  ],
});
