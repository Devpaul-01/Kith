// vitest.config.ts
//
// Separate from vite.config.ts (rather than merged via vite's own
// `test` key) so the production build config stays untouched by test
// tooling. Re-declares the same '@' alias vite.config.ts uses, since
// every source file under src/ imports via '@/...'.

import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

// Run west of UTC on every machine: a date-only value parsed as UTC midnight then
// shows the day before, so tests catch that instead of passing on a UTC server.
// Set here because a test file cannot change the timezone of its worker.
process.env.TZ = 'America/Los_Angeles';

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./tests/setup.ts'],
    css: false,
    // e2e/ holds Playwright specs (run via `npx playwright test`, see
    // playwright.config.ts), not vitest tests — vitest's default include
    // pattern (**/*.spec.ts) would otherwise pick them up and fail trying
    // to execute Playwright's test.describe() outside the Playwright
    // runner. e2e-pwa/ (npm run test:e2e:pwa) and its build output dist-e2e/
    // are Playwright territory for the same reason.
    exclude: ['node_modules', 'dist', 'dist-e2e', 'e2e', 'e2e-pwa', 'e2e-timeline', 'e2e-profile'],
  },
});
