"""Finish the documentation screenshots after capture_screenshots.mjs.

  * 02b-residents-psa-vs-worldpop.png: the map area of the census-based and WorldPop residents shots side by side,
    labelled, so the difference between the two estimates is visible;
  * every PNG in docs/img/traffic is reduced to a 256-colour palette (UI screenshots keep their look at a third of
    the size).

Run: uv run python scripts/docs/finish_screenshots.py
"""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parents[2] / "docs" / "img" / "traffic"
# the map area right of the tool rail and below the top bar, cropped to the same blocks in both shots
CROP = (440, 70, 1040, 850)


def label(img: Image.Image, text: str) -> None:
    d = ImageDraw.Draw(img)
    try:
        font = ImageFont.truetype("DejaVuSans-Bold.ttf", 22)
    except OSError:
        font = ImageFont.load_default()
    box = d.textbbox((0, 0), text, font=font)
    d.rectangle((10, 10, 30 + box[2], 26 + box[3]), fill=(11, 18, 32))
    d.text((20, 16), text, fill=(240, 244, 250), font=font)


def side_by_side() -> None:
    a = Image.open(OUT / "02-building-residents-psa.png").convert("RGB").crop(CROP)
    b = Image.open(OUT / "03-building-residents-worldpop.png").convert("RGB").crop(CROP)
    label(a, "Census (PSA) totals, as simulated")
    label(b, "WorldPop's own totals")
    gap = 8
    out = Image.new("RGB", (a.width + b.width + gap, a.height), (11, 18, 32))
    out.paste(a, (0, 0))
    out.paste(b, (a.width + gap, 0))
    out.save(OUT / "02b-residents-psa-vs-worldpop.png")


def shrink() -> None:
    for p in sorted(OUT.glob("*.png")):
        img = Image.open(p)
        if img.mode == "P":
            continue
        img.convert("RGB").quantize(colors=256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).save(p, optimize=True)
        print(f"{p.name}: {p.stat().st_size // 1024} KB")


if __name__ == "__main__":
    side_by_side()
    shrink()
