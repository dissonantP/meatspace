#!/usr/bin/env python3
"""Regenerates the app's logo: a real meatball photo, cropped to the ball and dithered (Floyd-Steinberg, four browns).

Run from the repo root: `python3 -I scripts/meatball-logo.py` (needs Pillow and NumPy). Reads
`third_party/meatball/source.jpg` (a crop of a CC0 photo, see third_party/README.md) and writes
`web/public/logo.svg` (also `site/landing/logo.svg`), `web/public/icon-192.png`, `icon-512.png` and
`apple-touch-icon.png`.
"""

import shutil
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "third_party/meatball/source.jpg"
GRID = 40  # the dither's pixels across; 40 stays readable at 16-32px and is crisp when enlarged
# Dark to light; the darkest still shows on the app's near-black background.
PALETTE = ["#3a1a0d", "#8a4120", "#d07a36", "#f6c28f"]
BG = "#0d0e10"
# The ball inside the 900px crop (left, top, right, bottom): the photo's ball is a little taller than wide.
BALL = (190, 100, 730, 790)


def hex_rgb(h: str) -> tuple[int, int, int]:
    return int(h[1:3], 16), int(h[3:5], 16), int(h[5:7], 16)


def dithered() -> tuple[np.ndarray, np.ndarray]:
    """The ball as GRID x GRID palette indexes (0-3) and a mask of the pixels inside the disc."""
    img = Image.open(SOURCE).convert("L").crop(BALL).resize((GRID, GRID), Image.LANCZOS)
    lum = np.asarray(img, dtype=float) / 255
    lo, hi = np.percentile(lum, 3), np.percentile(lum, 97)
    lum = np.clip((lum - lo) / (hi - lo), 0, 1) ** 0.9
    yy, xx = np.mgrid[0:GRID, 0:GRID]
    r = np.hypot(xx - (GRID - 1) / 2, yy - (GRID - 1) / 2)
    disc = r <= GRID / 2 - 0.5
    levels = np.linspace(0, 1, len(PALETTE))
    out = np.zeros((GRID, GRID), dtype=int)
    err = lum.copy()
    for y in range(GRID):
        for x in range(GRID):
            old = err[y, x]
            k = int(np.abs(levels - old).argmin())
            out[y, x] = k
            e = old - levels[k]
            for dx, dy, w in ((1, 0, 7 / 16), (-1, 1, 3 / 16), (0, 1, 5 / 16), (1, 1, 1 / 16)):
                if 0 <= x + dx < GRID and 0 <= y + dy < GRID:
                    err[y + dy, x + dx] += e * w
    # A one-pixel rim in the second tone, so the ball keeps its edge on a dark background.
    rim = disc & (r > GRID / 2 - 1.6)
    out[rim & (out < 1)] = 1
    return out, disc


def svg(idx: np.ndarray, disc: np.ndarray) -> str:
    rects = []
    for k, color in enumerate(PALETTE):
        runs = []
        for y in range(GRID):
            x = 0
            while x < GRID:
                if disc[y, x] and idx[y, x] == k:
                    x0 = x
                    while x < GRID and disc[y, x] and idx[y, x] == k:
                        x += 1
                    runs.append(f"M{x0} {y}h{x - x0}v1h-{x - x0}z")
                else:
                    x += 1
        if runs:
            rects.append(f'<path fill="{color}" d="{"".join(runs)}"/>')
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {GRID} {GRID}" shape-rendering="crispEdges">'
        f"<title>Meatspace</title>{''.join(rects)}</svg>\n"
    )


def png(idx: np.ndarray, disc: np.ndarray, size: int, pad: float) -> Image.Image:
    """The ball on the app's background, `pad` of the side kept clear around it."""
    rgb = np.zeros((GRID, GRID, 4), dtype=np.uint8)
    for k, color in enumerate(PALETTE):
        rgb[(idx == k) & disc] = (*hex_rgb(color), 255)
    ball = Image.fromarray(rgb, "RGBA")
    inner = round(size * (1 - 2 * pad))
    inner -= inner % GRID or 0  # whole pixels, so the dither stays crisp
    ball = ball.resize((inner, inner), Image.NEAREST)
    canvas = Image.new("RGBA", (size, size), (*hex_rgb(BG), 255))
    canvas.alpha_composite(ball, ((size - inner) // 2, (size - inner) // 2))
    return canvas.convert("RGB")


def main() -> None:
    idx, disc = dithered()
    (ROOT / "web/public/logo.svg").write_text(svg(idx, disc))
    shutil.copyfile(ROOT / "web/public/logo.svg", ROOT / "site/landing/logo.svg")
    png(idx, disc, 192, 0.1).save(ROOT / "web/public/icon-192.png")
    png(idx, disc, 512, 0.1).save(ROOT / "web/public/icon-512.png")
    png(idx, disc, 180, 0.1).save(ROOT / "web/public/apple-touch-icon.png")


if __name__ == "__main__":
    main()
