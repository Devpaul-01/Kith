import { defineConfig, devices } from '@playwright/test';
import { createRequire } from 'module';
import jwt from '../backend/node_modules/jsonwebtoken/index.js';

// Timeline E2E: real frontend, real API, real Postgres/PostgREST/Redis; Auth and
// Storage are local stand-ins (e2e-timeline/stack). Start the data services first:
//   bash backend/scripts/local-test-stack/start.sh
//   npx playwright test -c playwright.timeline.config.ts
const env = createRequire(import.meta.url)('./e2e-timeline/stack/env.cjs');
const secret = 'test-jwt-secret-at-least-32-characters-long';
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;

export default defineConfig({
  testDir: './e2e-timeline',
  outputDir: './test-results/timeline',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  reporter: [['list']],
  use: { baseURL: env.APP, serviceWorkers: 'block', launchOptions: executablePath ? { executablePath } : {} },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 860 } } }],
  webServer: [
    { command: 'node e2e-timeline/stack/gateway.cjs', port: 3005, reuseExistingServer: false },
    {
      command: 'node -r ../frontend/e2e-timeline/stack/auth-preload.cjs src/server.js',
      cwd: '../backend',
      port: 3100,
      reuseExistingServer: false,
      env: {
        NODE_ENV: 'test',
        PORT: '3100',
        SUPABASE_URL: env.GATEWAY,
        SUPABASE_SERVICE_ROLE_KEY: jwt.sign({ role: 'postgres' }, secret),
        SUPABASE_ANON_KEY: jwt.sign({ role: 'anon' }, secret),
        REDIS_URL: env.REDIS_URL,
        FRONTEND_URL: env.APP,
      },
    },
    { command: 'npx vite --port 5273 --strictPort', port: 5273, reuseExistingServer: false, env: { VITE_API_BASE_URL: env.API } },
  ],
});
