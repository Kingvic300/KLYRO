"""
Renders the Klyro mark as an animated GIF for emails: the eye looks left, right and blinks.
Email clients drop SVG and CSS animation, so a GIF is the only motion that works in Gmail and
Outlook. Geometry is the 32x32 favicon (frontend/public/favicon.svg).

    python3 backend/scripts/email-eye.py   ->  frontend/public/email/eye.gif
"""
import math
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parents[2] / 'frontend/public/email/eye.gif'
SIZE = 128          # output pixels (shown at 56 or 64 px, so it stays sharp on retina)
SS = 4              # supersampling
U = SIZE * SS / 32  # pixels per favicon unit
BG = (255, 255, 255)
YELLOW = (255, 210, 63)
INK = (20, 20, 22)
PUPIL = (17, 17, 20)


def p(x, y):
    return (x * U, y * U)


def mark(look: float, lid: float) -> Image.Image:
    """look: -1 (left) to 1 (right). lid: 1 open, 0 shut."""
    im = Image.new('RGB', (SIZE * SS, SIZE * SS), BG)
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, SIZE * SS - 1, SIZE * SS - 1], radius=8 * U, fill=YELLOW)

    # The keyhole, in favicon units after translate(3.2 2.4) scale(0.8).
    t = lambda x, y: p(3.2 + 0.8 * x, 2.4 + 0.8 * y)
    cx, cy = 16, 12
    r = 10 * 0.8 * U
    hx, hy = t(cx, cy)
    d.ellipse([hx - r, hy - r, hx + r, hy + r], fill=INK)
    d.polygon([t(11.6, 19.5), t(9.6, 28.2), t(10.6, 30), t(21.4, 30), t(22.4, 28.2), t(20.4, 19.5)], fill=INK)

    # Eye: an almond (two quadratic curves), squashed toward its middle line to blink.
    def q(a, c, b, n=40):
        return [((1 - s) ** 2 * a[0] + 2 * (1 - s) * s * c[0] + s * s * b[0], (1 - s) ** 2 * a[1] + 2 * (1 - s) * s * c[1] + s * s * b[1]) for s in (i / n for i in range(n + 1))]

    squash = lambda pt: (pt[0], cy + (pt[1] - cy) * max(lid, 0.06))
    top = q((9.4, 12), (16, 3.9), (22.6, 12))
    bot = q((22.6, 12), (16, 20.1), (9.4, 12))
    eye = [t(*squash(pt)) for pt in top + bot]
    d.polygon(eye, fill=YELLOW)

    if lid > 0.25:
        # Pupil, clipped to the almond so it never pokes out while it looks around.
        layer = Image.new('L', im.size, 0)
        ImageDraw.Draw(layer).polygon(eye, fill=255)
        dot = Image.new('L', im.size, 0)
        px, py = t(cx + look * 2.6, cy)
        pr = 2.3 * 0.8 * U
        ImageDraw.Draw(dot).ellipse([px - pr, py - pr * lid, px + pr, py + pr * lid], fill=255)
        from PIL import ImageChops
        im.paste(PUPIL, mask=ImageChops.multiply(layer, dot))
    return im.resize((SIZE, SIZE), Image.LANCZOS)


def ease(a, b, n):
    return [a + (b - a) * (0.5 - 0.5 * math.cos(math.pi * i / n)) for i in range(1, n + 1)]


# (look, lid, ms) per frame.
frames: list[tuple[float, float, int]] = [(0, 1, 1400)]
frames += [(v, 1, 40) for v in ease(0, -1, 5)] + [(-1, 1, 700)]
frames += [(v, 1, 40) for v in ease(-1, 1, 8)] + [(1, 1, 700)]
frames += [(v, 1, 40) for v in ease(1, 0, 5)] + [(0, 1, 900)]
frames += [(0, l, 30) for l in (0.6, 0.2, 0.0)] + [(0, 0, 60)] + [(0, l, 30) for l in (0.2, 0.6)] + [(0, 1, 1600)]
frames += [(0, l, 30) for l in (0.5, 0.0)] + [(0, l, 30) for l in (0.5,)] + [(0, 1, 2200)]

imgs = [mark(look, lid).convert('P', palette=Image.ADAPTIVE, colors=32) for look, lid, _ in frames]
OUT.parent.mkdir(parents=True, exist_ok=True)
imgs[0].save(OUT, save_all=True, append_images=imgs[1:], duration=[ms for *_, ms in frames], loop=0, optimize=True, disposal=1)
# A still for clients that show only the first frame (some Outlook versions): the same file's first frame is open-eyed.
mark(0, 1).save(OUT.with_name('mark.png'), optimize=True)
print(OUT, OUT.stat().st_size, 'bytes,', len(frames), 'frames')
