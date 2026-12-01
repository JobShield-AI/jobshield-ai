#!/usr/bin/env python3
"""
JobShield AI — icon generator (zero third-party build tools required in the extension itself)

Generates:
  icons/icon.svg      vector master
  icons/icon16.png    16x16
  icons/icon48.png    48x48
  icons/icon128.png   128x128

Usage:
  python tools/make_icons.py          # needs Pillow for the PNGs
  python tools/make_icons.py --svg    # SVG only, no Pillow needed

The PNGs are committed to the repo, so loading the extension unpacked never
fails with a missing-asset error. Re-run this script only if you redesign the mark.
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "icons"
OUT.mkdir(parents=True, exist_ok=True)

SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <title>JobShield AI</title>
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0d1728"/>
      <stop offset="1" stop-color="#1c2c4c"/>
    </linearGradient>
    <linearGradient id="edge" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#7df3dc"/>
      <stop offset="1" stop-color="#8ea2ff"/>
    </linearGradient>
  </defs>
  <rect x="2" y="2" width="124" height="124" rx="30" fill="url(#bg)"/>
  <rect x="2" y="2" width="124" height="124" rx="30" fill="none" stroke="url(#edge)" stroke-opacity=".38" stroke-width="2"/>
  <path d="M64 16 106 31 V62 C106 88 88 104 64 114 C40 104 22 88 22 62 V31 Z"
        fill="#5eead4" fill-opacity=".13" stroke="url(#edge)" stroke-width="7" stroke-linejoin="round"/>
  <path d="M46 62 L58 74 L84 46" fill="none" stroke="#eafff9" stroke-width="9"
        stroke-linecap="round" stroke-linejoin="round"/>
</svg>
"""


def write_svg() -> None:
    (OUT / "icon.svg").write_text(SVG, encoding="utf-8")
    print("wrote icons/icon.svg")


def _mix(a: tuple[int, int, int], b: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def render_png(size: int) -> None:
    from PIL import Image, ImageDraw  # type: ignore

    ss = 4                      # supersampling factor for crisp edges at 16px
    W = H = size * ss
    k = W / 128.0              # design units -> device pixels

    def xy(pt: tuple[float, float]) -> tuple[int, int]:
        return (int(round(pt[0] * k)), int(round(pt[1] * k)))

    # 1) vertical gradient background, clipped to a rounded square
    top = (13, 23, 40)
    bottom = (28, 44, 76)
    grad = Image.new("RGB", (W, H))
    gd = ImageDraw.Draw(grad)
    for y in range(H):
        gd.line([(0, y), (W, y)], fill=_mix(top, bottom, y / max(1, H - 1)))

    mask = Image.new("L", (W, H), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [0, 0, W - 1, H - 1], radius=max(2, int(30 * k)), fill=255
    )
    canvas = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    canvas.paste(grad, (0, 0), mask)

    # 2) subtle rim light — composited on its own layer so alpha blends, not replaces
    rim = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(rim).rounded_rectangle(
        [int(1 * k), int(1 * k), W - 1 - int(1 * k), H - 1 - int(1 * k)],
        radius=max(2, int(30 * k)),
        outline=(125, 243, 220, 90),
        width=max(1, int(2 * k)),
    )
    canvas = Image.alpha_composite(canvas, rim)

    # 3) shield outline (parametric bottom curve, symmetric about x=64)
    n = 26
    right = []
    for i in range(n + 1):
        t = i / n
        right.append((106 - 42 * t, 62 + 52 * (t ** 0.7)))
    left = [(128 - x, y) for (x, y) in reversed(right)]
    pts = [(64, 16), (106, 31), (106, 62)] + right[1:] + left[1:] + [(22, 31)]
    poly = [xy(p) for p in pts]

    # Draw on a transparent overlay and alpha_composite, otherwise Pillow's
    # RGBA draw mode REPLACES pixels and the translucent fill eats the glow.
    art = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ad = ImageDraw.Draw(art)
    ad.line(poly + [poly[0]], fill=(94, 234, 212, 55),
            width=max(1, int(17 * k)), joint="curve")       # outer halo
    ad.polygon(poly, fill=(94, 234, 212, 34))               # covers inner half of halo
    ad.line(poly + [poly[0]], fill=(125, 243, 220, 255),
            width=max(1, int(7 * k)), joint="curve")        # crisp edge

    # 4) check mark — the highest-contrast element, must survive at 16px
    check = [xy(p) for p in [(46, 62), (58, 74), (84, 46)]]
    ad.line(check, fill=(234, 255, 249, 255), width=max(1, int(9 * k)), joint="curve")
    for p in (check[0], check[-1]):
        r = max(1, int(4.5 * k))
        ad.ellipse([p[0] - r, p[1] - r, p[0] + r, p[1] + r], fill=(234, 255, 249, 255))
    canvas = Image.alpha_composite(canvas, art)

    out = canvas.resize((size, size), Image.LANCZOS)
    path = OUT / f"icon{size}.png"
    out.save(path, "PNG", optimize=True)
    print(f"wrote icons/icon{size}.png  ({size}x{size})")


def main() -> None:
    write_svg()
    if "--svg" in sys.argv:
        return
    try:
        for s in (16, 48, 128):
            render_png(s)
    except ImportError:
        print("Pillow not installed -> PNGs not regenerated (committed PNGs are still used).")
        print("Install with:  python -m pip install Pillow")


if __name__ == "__main__":
    main()
