"""Side-by-side fidelity sheets: the owner's mockup crop next to the build's screenshot.

Usage (from the repository root, after `node apps/ui/scripts/e2e.mjs --screenshots`):
    python3 -I apps/ui/scripts/fidelity-sheets.py

Writes docs/ui/fidelity/*.png. Each sheet scales both images to the same height so
layout, proportions, colour and type can be compared directly. Mockup crops come
from docs/design/mockups/crops (a phone frame and status bar are part of the
mockup; the build renders the app area only).
"""
import os
import sys

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..'))
CROPS = os.path.join(ROOT, 'docs', 'design', 'mockups', 'crops')
SHOTS = os.path.join(ROOT, 'docs', 'ui', 'screenshots')
OUT = os.path.join(ROOT, 'docs', 'ui', 'fidelity')

SHEETS = [
    # (output name, mockup crop, screenshot, target height, title)
    ('desktop-month-dark', 'desktop-window.png', 'desktop-dark-01-month.png', 900, 'Desktop month (dark) - mockup vs build 1440x900'),
    ('desktop-month-light', 'desktop-window.png', 'desktop-light-01-month.png', 900, 'Desktop month (light, derived) - mockup (dark) vs build'),
    ('desktop-review-dark', 'mobile-5-review-shifts.png', 'desktop-dark-10-rota-review.png', 900, 'Review Shifts - mobile mockup vs desktop build'),
    ('mobile-1-welcome-dark', 'mobile-1-welcome.png', 'mobile-dark-01-welcome.png', 1100, 'Mobile 1 Welcome (dark)'),
    ('mobile-2-month-dark', 'mobile-2-month.png', 'mobile-dark-02-month.png', 1100, 'Mobile 2 Month (dark)'),
    ('mobile-3-agenda-dark', 'mobile-3-agenda.png', 'mobile-dark-03-agenda.png', 1100, 'Mobile 3 Agenda (dark)'),
    ('mobile-4-import-rota-dark', 'mobile-4-import-rota.png', 'mobile-dark-04-import-rota.png', 1100, 'Mobile 4 Import Rota (dark)'),
    ('mobile-5-review-shifts-dark', 'mobile-5-review-shifts.png', 'mobile-dark-05-review-shifts.png', 1100, 'Mobile 5 Review Shifts (dark)'),
    ('mobile-6-together-time-dark', 'mobile-6-together-time.png', 'mobile-dark-06-together-time.png', 1100, 'Mobile 6 Together Time (dark)'),
    ('mobile-2-month-light', 'mobile-2-month.png', 'mobile-light-02-month.png', 1100, 'Mobile 2 Month (light, derived) - mockup (dark) vs build'),
]

BG = (46, 50, 58)
FG = (245, 247, 250)


def font(size, bold=False):
    for path in (
        '/usr/share/fonts/opentype/inter/Inter-Bold.otf' if bold else '/usr/share/fonts/opentype/inter/Inter-Regular.otf',
        '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf' if bold else '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    ):
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def fit(im, height):
    w, h = im.size
    return im.resize((round(w * height / h), height), Image.LANCZOS)


def fit_width(im, width):
    w, h = im.size
    return im.resize((width, round(h * width / w)), Image.LANCZOS)


def stacked(name, crop, shot, width, title):
    """Desktop sheets: mockup above build at the same width, so proportions compare directly."""
    a = fit_width(Image.open(os.path.join(CROPS, crop)).convert('RGB'), width)
    b = fit_width(Image.open(os.path.join(SHOTS, shot)).convert('RGB'), width)
    pad, head, gap = 28, 92, 44
    W = width + pad * 2
    H = head + a.height + gap + b.height + pad
    out = Image.new('RGB', (W, H), BG)
    d = ImageDraw.Draw(out)
    d.text((pad, 14), title, fill=FG, font=font(30, True))
    d.text((pad, head - 32), f'Mockup: docs/design/mockups/crops/{crop}', fill=(200, 206, 214), font=font(20))
    out.paste(a, (pad, head))
    d.text((pad, head + a.height + 12), f'Build: docs/ui/screenshots/{shot}', fill=(200, 206, 214), font=font(20))
    out.paste(b, (pad, head + a.height + gap))
    path = os.path.join(OUT, f'{name}.png')
    out.save(path, optimize=True)
    return path


def sheet(name, crop, shot, height, title):
    if name.startswith('desktop-month'):
        return stacked(name, crop, shot, 1440, title)
    a = fit(Image.open(os.path.join(CROPS, crop)).convert('RGB'), height)
    b = fit(Image.open(os.path.join(SHOTS, shot)).convert('RGB'), height)
    pad, head = 28, 92
    W = a.width + b.width + pad * 3
    H = height + head + pad
    out = Image.new('RGB', (W, H), BG)
    d = ImageDraw.Draw(out)
    d.text((pad, 16), title, fill=FG, font=font(30, True))
    d.text((pad, 58), f'Mockup: docs/design/mockups/crops/{crop}', fill=(200, 206, 214), font=font(20))
    d.text((pad * 2 + a.width, 58), f'Build: docs/ui/screenshots/{shot}', fill=(200, 206, 214), font=font(20))
    out.paste(a, (pad, head))
    out.paste(b, (pad * 2 + a.width, head))
    path = os.path.join(OUT, f'{name}.png')
    out.save(path, optimize=True)
    return path


def main():
    os.makedirs(OUT, exist_ok=True)
    missing = [s for s in SHEETS if not os.path.exists(os.path.join(SHOTS, s[2]))]
    if missing:
        print('missing screenshots (run e2e.mjs --screenshots first):', ', '.join(m[2] for m in missing))
        sys.exit(1)
    for s in SHEETS:
        print(os.path.relpath(sheet(*s), ROOT))


if __name__ == '__main__':
    main()
