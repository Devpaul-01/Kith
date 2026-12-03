import { defineConfig, devices } from '@playwright/test';

// Browser e2e for the PWA + web push work, in its own suite so it never runs
// as part of (or depends on) the main e2e job, which needs a seeded backend.
//
//   npm run test:e2e:pwa
//
// It builds a PRODUCTION bundle (service workers are not registered in dev)
// with dummy Firebase config into dist-e2e/, serves it, and mocks the backend
// and Google endpoints inside the tests. See e2e-pwa/pwa.spec.ts.
//
// As in playwright.config.ts: set PLAYWRIGHT_CHROMIUM_PATH to use a browser
// binary Playwright can't download itself.
const PORT = 4173;
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;

// Dummy, non-secret values. The VAPID key only needs to be well-formed base64url (65 bytes).
const buildEnv = {
  VITE_API_BASE_URL: 'https://api.kith.test',
  VITE_SUPABASE_URL: 'https://sb.kith.test',
  VITE_SUPABASE_ANON_KEY: 'anon',
  VITE_FIREBASE_API_KEY: 'e2e-api-key',
  VITE_FIREBASE_AUTH_DOMAIN: 'e2e.firebaseapp.com',
  VITE_FIREBASE_PROJECT_ID: 'e2e-project',
  VITE_FIREBASE_STORAGE_BUCKET: 'e2e.appspot.com',
  VITE_FIREBASE_MESSAGING_SENDER_ID: '123456789',
  VITE_FIREBASE_APP_ID: '1:123456789:web:abc',
  VITE_FIREBASE_VAPID_KEY: Buffer.alloc(65, 4).toString('base64url'),
};

export default defineConfig({
  testDir: './e2e-pwa',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [{
    name: 'chromium',
    use: {
      ...devices['Desktop Chrome'],
      launchOptions: executablePath ? { executablePath, args: ['--no-sandbox', '--disable-setuid-sandbox'] } : {},
    },
  }],
  webServer: {
    command: `npx vite build --outDir dist-e2e --emptyOutDir && npx vite preview --outDir dist-e2e --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    // Never reuse a server: the update test rewrites dist-e2e/sw.js, so it must be ours.
    reuseExistingServer: false,
    timeout: 180_000,
    env: buildEnv,
  },
});
