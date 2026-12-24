# Draws the app and tray icons: one path splitting in two, turquoise for the tunnel, saffron for direct.
from PIL import Image, ImageDraw
import os
OUT = os.path.join(os.path.dirname(__file__), '..', 'src', 'ui')
N = 1024

def bez(p0, p1, p2, p3, n=120):
    for i in range(n + 1):
        t = i / n; u = 1 - t
        yield tuple(u**3*a + 3*u*u*t*b + 3*u*t*t*c + t**3*d for a, b, c, d in zip(p0, p1, p2, p3))

def stroke(d, pts, w, fill):
    for x, y in pts:
        d.ellipse((x - w/2, y - w/2, x + w/2, y + w/2), fill=fill)

def glyph(d, main, side, w):
    stroke(d, bez((512, 800), (512, 560), (740, 560), (740, 300)), w, side)
    stroke(d, bez((512, 800), (512, 560), (284, 560), (284, 300)), w, main)

def app():
    im = Image.new('RGBA', (N, N), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    d.rounded_rectangle((40, 40, 984, 984), 220, fill='#0f766c')
    glyph(d, '#ffffff', '#f2b94b', 120)
    return im

def tray(on):
    im = Image.new('RGBA', (N, N), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    d.rounded_rectangle((20, 20, 1004, 1004), 230, fill='#0f9a8b' if on else '#6b7f7b')
    glyph(d, '#ffffff', '#ffd27a' if on else '#d5dedb', 150)
    return im

big = app()
big.resize((512, 512), Image.LANCZOS).save(os.path.join(OUT, 'icon.png'))
big.resize((256, 256), Image.LANCZOS).save(os.path.join(OUT, '..', '..', 'build', 'icon.ico'), sizes=[(s, s) for s in (16, 24, 32, 48, 64, 128, 256)])
for on in (True, False):
    tray(on).resize((32, 32), Image.LANCZOS).save(os.path.join(OUT, f"tray-{'on' if on else 'off'}.png"))
