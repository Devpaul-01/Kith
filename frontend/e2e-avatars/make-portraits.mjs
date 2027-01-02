// Regenerates the illustrated test portraits in ./fixtures (committed, so tests need not run this).
import { chromium } from '@playwright/test';

const people = [
  ['ada',   '#1d4ed8', '#8d5524', '#1c1917', 'M50 18c-24 0-30 20-28 34 4-14 12-20 28-20s24 6 28 20c2-14-4-34-28-34z'],
  ['bola',  '#b45309', '#c68642', '#292524', 'M50 16c-18 0-28 12-27 30 8-12 18-16 27-16s19 4 27 16c1-18-9-30-27-30z'],
  ['chidi', '#047857', '#5c3a21', '#0c0a09', 'M50 20c-20 0-26 12-26 24 6-8 14-11 26-11s20 3 26 11c0-12-6-24-26-24z'],
  ['dami',  '#7c3aed', '#a8683a', '#431407', 'M50 12c-27 0-34 26-30 58l10-4c-6-22 2-34 20-34s26 12 20 34l10 4c4-32-3-58-30-58z'],
  ['bola2', '#be123c', '#c68642', '#292524', 'M50 14c-22 0-30 16-27 38 7-16 17-20 27-20s20 4 27 20c3-22-5-38-27-38z'],
];
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
const page = await browser.newPage({ viewport: { width: 256, height: 256 } });
for (const [name, bg, skin, hair, style] of people) {
  await page.setContent(`<body style="margin:0"><svg viewBox="0 0 100 100" width="256" height="256">
    <rect width="100" height="100" fill="${bg}"/><path d="M14 100c2-22 18-30 36-30s34 8 36 30z" fill="#f8fafc"/>
    <rect x="42" y="58" width="16" height="16" rx="7" fill="${skin}"/><ellipse cx="50" cy="45" rx="22" ry="25" fill="${skin}"/>
    <path d="${style}" fill="${hair}"/><circle cx="42" cy="47" r="2.4" fill="#111827"/><circle cx="58" cy="47" r="2.4" fill="#111827"/>
    <path d="M42 57q8 6 16 0" stroke="#111827" stroke-width="2" fill="none" stroke-linecap="round"/></svg></body>`);
  await page.screenshot({ path: new URL(`./fixtures/${name}.png`, import.meta.url).pathname });
}
await browser.close();
