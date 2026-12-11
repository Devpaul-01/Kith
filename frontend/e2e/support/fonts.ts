/**
 * Serves the app's web font from local files when Google Fonts can't be
 * reached (sandboxed CI), so screenshots show Plus Jakarta Sans rather than a
 * fallback face. Point E2E_FONT_DIR at a folder holding
 * plus-jakarta-sans-latin-<weight>-normal.woff2 (from @fontsource/plus-jakarta-sans).
 * Without it, nothing is changed.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';

const WEIGHTS = [400, 500, 600, 700, 800];
const FILE_HOST = 'https://fonts.gstatic.com/local-e2e/';

export async function useLocalFonts(page: Page) {
  const dir = process.env.E2E_FONT_DIR;
  if (!dir || !fs.existsSync(dir)) return;
  const css = WEIGHTS.map((weight) => `@font-face{font-family:'Plus Jakarta Sans';font-style:normal;font-weight:${weight};`
    + `font-display:swap;src:url(${FILE_HOST}${weight}.woff2) format('woff2');}`).join('\n');
  await page.route('https://fonts.googleapis.com/**', (route) => route.fulfill({ contentType: 'text/css', body: css }));
  await page.route(`${FILE_HOST}*`, (route) => {
    const weight = path.basename(new URL(route.request().url()).pathname, '.woff2');
    route.fulfill({
      contentType: 'font/woff2',
      body: fs.readFileSync(path.join(dir, `plus-jakarta-sans-latin-${weight}-normal.woff2`)),
    });
  });
}
