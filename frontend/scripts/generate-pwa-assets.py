#!/usr/bin/env python3
"""Regenerates the PWA icons and iOS splash images in public/.

    pip install pillow
    python3 scripts/generate-pwa-assets.py [--font /path/to/Bold.ttf]

These are generated from the brand palette (blue #2563EB, ink #0F172A, page
#F8FAFC) as placeholders. To use real artwork, replace the PNGs in
public/icons and public/splash (keep the file names and pixel sizes) and don't
re-run this script.
"""
import argparse, os
from PIL import Image, ImageDraw, ImageFont

BLUE, INK, PAGE, WHITE = '#2563EB', '#0F172A', '#F8FAFC', '#FFFFFF'
ROOT = os.path.join(os.path.dirname(__file__), '..', 'public')

# (file, css width, css height, device pixel ratio) - portrait iOS launch images
SPLASH = [
    ('iphone-1290x2796', 430, 932, 3),   # 15/14 Pro Max, 15/14 Plus
    ('iphone-1179x2556', 393, 852, 3),   # 15/14 Pro, 15
    ('iphone-1170x2532', 390, 844, 3),   # 14, 13, 13 Pro, 12
    ('iphone-1284x2778', 428, 926, 3),   # 13/12 Pro Max
    ('iphone-1125x2436', 375, 812, 3),   # X, XS, 11 Pro, 13 mini
    ('iphone-1242x2688', 414, 896, 3),   # XS Max, 11 Pro Max
    ('iphone-828x1792',  414, 896, 2),   # XR, 11
    ('iphone-750x1334',  375, 667, 2),   # SE, 8, 7
    ('ipad-2048x2732',   1024, 1366, 2), # iPad Pro 12.9
    ('ipad-1668x2388',   834, 1194, 2),  # iPad Pro 11
    ('ipad-1640x2360',   820, 1180, 2),  # iPad Air / 10.9
]

def font(path, size):
    return ImageFont.truetype(path, size)

def centered(draw, text, fnt, box, fill):
    x0, y0, x1, y1 = box
    l, t, r, b = draw.textbbox((0, 0), text, font=fnt)
    draw.text(((x0 + x1 - (r - l)) / 2 - l, (y0 + y1 - (b - t)) / 2 - t), text, font=fnt, fill=fill)

def icon(path, size, glyph_ratio, rounded, font_path):
    S = size * 4  # supersample for smooth edges
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if rounded:
        d.rounded_rectangle((0, 0, S - 1, S - 1), radius=int(S * 0.22), fill=BLUE)
    else:
        d.rectangle((0, 0, S, S), fill=BLUE)
    centered(d, 'k', font(font_path, int(S * glyph_ratio)), (0, 0, S, S), WHITE)
    img.resize((size, size), Image.LANCZOS).save(path, optimize=True)

def splash(path, w, h, font_path):
    img = Image.new('RGB', (w, h), PAGE)
    d = ImageDraw.Draw(img)
    f = font(font_path, int(min(w, h) * 0.16))
    ki, th = 'ki', 'th'
    wk = d.textlength(ki, font=f); wt = d.textlength(th, font=f)
    x = (w - (wk + wt)) / 2
    _, t, _, b = d.textbbox((0, 0), 'kith', font=f)
    y = (h - (b - t)) / 2 - t - h * 0.03
    d.text((x, y), ki, font=f, fill=INK)
    d.text((x + wk, y), th, font=f, fill=BLUE)
    img.save(path, optimize=True)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--font', default='/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf')
    a = ap.parse_args()

    icons = os.path.join(ROOT, 'icons'); os.makedirs(icons, exist_ok=True)
    icon(os.path.join(icons, 'icon-192.png'), 192, 0.70, True, a.font)   # also referenced by the backend push payload
    icon(os.path.join(icons, 'icon-512.png'), 512, 0.70, True, a.font)
    icon(os.path.join(icons, 'maskable-512.png'), 512, 0.52, False, a.font)  # glyph inside the 80% safe zone
    icon(os.path.join(icons, 'apple-touch-icon.png'), 180, 0.62, False, a.font)  # iOS applies its own rounding
    icon(os.path.join(icons, 'favicon-32.png'), 32, 0.74, True, a.font)

    sp = os.path.join(ROOT, 'splash'); os.makedirs(sp, exist_ok=True)
    for name, cw, ch, dpr in SPLASH:
        splash(os.path.join(sp, name + '.png'), cw * dpr, ch * dpr, a.font)

    print('<!-- iOS launch images (generated) -->')
    for name, cw, ch, dpr in SPLASH:
        print(f'<link rel="apple-touch-startup-image" href="/splash/{name}.png" media="(device-width: {cw}px) and (device-height: {ch}px) and (-webkit-device-pixel-ratio: {dpr}) and (orientation: portrait)"/>')

if __name__ == '__main__':
    main()
