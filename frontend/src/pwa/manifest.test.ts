// Installability checks that would otherwise only surface in Lighthouse/devtools.
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const root = path.resolve(__dirname, '../..');
const pub = (p: string) => path.join(root, 'public', p.replace(/^\//, ''));
const manifest = JSON.parse(fs.readFileSync(pub('manifest.webmanifest'), 'utf8'));
const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function pngSize(file: string): { w: number; h: number } {
  const b = fs.readFileSync(file);
  expect(b.subarray(1, 4).toString()).toBe('PNG');
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

describe('web app manifest', () => {
  it('has the fields browsers require for installability', () => {
    expect(manifest.name).toBeTruthy();
    expect(manifest.short_name).toBeTruthy();
    expect(manifest.start_url).toBeTruthy();
    expect(['standalone', 'fullscreen', 'minimal-ui']).toContain(manifest.display);
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('start_url and shortcuts are inside the scope', () => {
    const scope = new URL(manifest.scope, 'https://kith.test/');
    const inScope = (u: string) => new URL(u, 'https://kith.test/').pathname.startsWith(scope.pathname);
    expect(inScope(manifest.start_url)).toBe(true);
    for (const s of manifest.shortcuts ?? []) expect(inScope(s.url)).toBe(true);
  });

  it('declares 192 and 512 icons plus a dedicated maskable icon (never "any maskable")', () => {
    const icons = manifest.icons as Array<{ src: string; sizes: string; purpose?: string }>;
    const any = icons.filter((i) => (i.purpose ?? 'any') === 'any');
    expect(any.map((i) => i.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']));
    expect(icons.some((i) => i.purpose === 'maskable')).toBe(true);
    expect(icons.some((i) => /any\s+maskable|maskable\s+any/.test(i.purpose ?? ''))).toBe(false);
  });

  it('every icon file exists and is exactly the size it declares', () => {
    const all = [...manifest.icons, ...(manifest.shortcuts ?? []).flatMap((s: any) => s.icons ?? [])];
    for (const icon of all) {
      expect(fs.existsSync(pub(icon.src)), icon.src).toBe(true);
      const [w, h] = icon.sizes.split('x').map(Number);
      expect(pngSize(pub(icon.src)), icon.src).toEqual({ w, h });
    }
  });

  it('serves the icon path the backend push payload references (/icons/icon-192.png)', () => {
    const backend = fs.readFileSync(path.resolve(root, '../backend/src/services/notification_delivery.service.js'), 'utf8');
    const referenced = backend.match(/icon:\s*'(\/icons\/[^']+)'/)?.[1];
    expect(referenced).toBe('/icons/icon-192.png');
    expect(fs.existsSync(pub(referenced!))).toBe(true);
  });
});

describe('index.html', () => {
  it('links the manifest, icons, theme colour, and uses viewport-fit=cover', () => {
    expect(indexHtml).toContain('<link rel="manifest" href="/manifest.webmanifest"');
    expect(indexHtml).toMatch(/rel="apple-touch-icon" href="\/icons\/apple-touch-icon\.png"/);
    expect(indexHtml).toContain('name="theme-color" content="' + manifest.theme_color + '"');
    expect(indexHtml).toContain('viewport-fit=cover');
    expect(indexHtml).toContain('apple-mobile-web-app-capable');
  });

  it('every linked icon / iOS launch image exists with the pixel size its media query implies', () => {
    const hrefs = [...indexHtml.matchAll(/<link[^>]+href="(\/(?:icons|splash)\/[^"]+|\/favicon\.svg)"/g)].map((m) => m[1]);
    expect(hrefs.length).toBeGreaterThan(5);
    for (const href of hrefs) expect(fs.existsSync(pub(href)), href).toBe(true);

    for (const m of indexHtml.matchAll(/href="(\/splash\/[^"]+)" media="\(device-width: (\d+)px\) and \(device-height: (\d+)px\) and \(-webkit-device-pixel-ratio: (\d)\)/g)) {
      const [, href, w, h, dpr] = m;
      expect(pngSize(pub(href)), href).toEqual({ w: +w * +dpr, h: +h * +dpr });
    }
  });
});
