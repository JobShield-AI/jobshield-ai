#!/usr/bin/env python3
"""Generate every JobShield AI marketing asset with headless Chrome + Pillow + FFmpeg.

Run from anywhere:  python marketing/source/generate.py
Requires: Chrome at the standard Windows path, Pillow, imageio-ffmpeg.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import quote_plus

from PIL import Image

try:
    import imageio_ffmpeg

    FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
except ImportError:  # pragma: no cover - fallback when ffmpeg is on PATH
    FFMPEG = shutil.which("ffmpeg") or "ffmpeg"

SRC = Path(__file__).resolve().parent
ROOT = SRC.parents[1]
OUT = ROOT / "marketing"
FRAMES = SRC / "frames"
CHROME = Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe")
if not CHROME.exists():
    CHROME = Path(shutil.which("chrome") or shutil.which("google-chrome") or str(CHROME))

STILLS = [
    ("store-1-scam-radar", "store-1-scam-radar.png", 1280, 800),
    ("store-2-auto-badge", "store-2-auto-badge.png", 1280, 800),
    ("store-3-ats-match", "store-3-ats-match.png", 1280, 800),
    ("store-4-proposal-writer", "store-4-proposal-writer.png", 1280, 800),
    ("store-5-viral-share", "store-5-viral-share.png", 1280, 800),
    ("store-6-multi-ai", "store-6-multi-ai.png", 1280, 800),
    ("promo-small", "promo-small-440x280.png", 440, 280),
    ("marquee", "promo-marquee-1400x560.png", 1400, 560),
]
STORE_STILLS = STILLS[:6]

DEMO_W, DEMO_H = 960, 600
DEMO_FRAMES = 84
DEMO_FPS = 12
SUPERSAMPLE = 2


def chrome_shot(url: str, width: int, height: int, raw: Path, scale: int, profile: Path) -> None:
    args = [
        str(CHROME),
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--hide-scrollbars",
        "--no-first-run",
        "--disable-extensions",
        "--disable-default-apps",
        "--virtual-time-budget=250",
        f"--force-device-scale-factor={scale}",
        f"--window-size={width},{height}",
        f"--user-data-dir={profile}",
        f"--screenshot={raw}",
        url,
    ]
    result = subprocess.run(args, capture_output=True, text=True, timeout=120)
    if not raw.exists():
        raise RuntimeError(
            f"Chrome did not write a screenshot for {url}\n"
            f"stdout: {result.stdout[-800:]}\nstderr: {result.stderr[-800:]}"
        )


def render(mode: str, width: int, height: int, target: Path, scale: int, profile: Path,
           frame: int | None = None) -> None:
    params = f"mode={quote_plus(mode)}"
    if frame is not None:
        params += f"&f={frame}"
    url = f"file:///{SRC.as_posix()}/render.html?{params}"

    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
        raw = Path(tmp.name)
    try:
        chrome_shot(url, width, height, raw, scale, profile)
        with Image.open(raw) as img:
            expected = (width * scale, height * scale)
            if img.size != expected:
                raise RuntimeError(f"Unexpected raw screenshot size {img.size}, expected {expected}")
            if scale != 1:
                img = img.resize((width, height), Image.Resampling.LANCZOS)
            img.convert("RGB").save(target, format="PNG", optimize=True, compress_level=9)
    finally:
        raw.unlink(missing_ok=True)


def encode_demo() -> tuple[Path, Path]:
    FRAMES.mkdir(parents=True, exist_ok=True)
    pattern = str(FRAMES / "frame_%03d.png")

    gif = OUT / "demo.gif"
    mp4 = OUT / "demo.mp4"

    palette = (
        f"[0:v]split[a][b];"
        f"[a]palettegen=stats_mode=diff[p];"
        f"[b][p]paletteuse=dither=sierra2_4a"
    )
    subprocess.run(
        [FFMPEG, "-y", "-hide_banner", "-loglevel", "error",
         "-framerate", str(DEMO_FPS), "-i", pattern,
         "-filter_complex", palette, "-loop", "0", "-an", str(gif)],
        check=True,
    )
    subprocess.run(
        [FFMPEG, "-y", "-hide_banner", "-loglevel", "error",
         "-framerate", str(DEMO_FPS), "-i", pattern,
         "-c:v", "libx264", "-preset", "slow", "-crf", "20",
         "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", str(mp4)],
        check=True,
    )
    return gif, mp4


def probe_mp4(path: Path) -> str:
    result = subprocess.run([FFMPEG, "-hide_banner", "-i", str(path)], capture_output=True, text=True)
    for line in result.stderr.splitlines():
        if "Video:" in line:
            return line.strip()
    return "no video stream found"


def verify(paths: list[Path]) -> dict:
    report = {}
    for p in paths:
        entry: dict = {"bytes": p.stat().st_size, "kib": round(p.stat().st_size / 1024, 1)}
        if p.suffix.lower() == ".png":
            entry["sha256"] = hashlib.sha256(p.read_bytes()).hexdigest()
            with Image.open(p) as img:
                entry["size"] = list(img.size)
                entry["mode"] = img.mode
        elif p.suffix.lower() == ".gif":
            with Image.open(p) as img:
                entry["size"] = list(img.size)
                entry["frames"] = getattr(img, "n_frames", 1)
                entry["duration_s"] = round(getattr(img, "n_frames", 1) / DEMO_FPS, 2)
        elif p.suffix.lower() == ".mp4":
            entry["stream"] = probe_mp4(p)
            entry["duration_s"] = round(DEMO_FRAMES / DEMO_FPS, 2)
        report[p.name] = entry
    return report


def main() -> int:
    global FRAMES
    ap = argparse.ArgumentParser()
    ap.add_argument("--stills-only", action="store_true")
    ap.add_argument("--demo-only", action="store_true")
    ap.add_argument("--store-only", action="store_true",
                    help="re-render the six store screenshots, keep other assets and verify all")
    args = ap.parse_args()

    OUT.mkdir(parents=True, exist_ok=True)
    outputs: list[Path] = []

    with tempfile.TemporaryDirectory(prefix="jsai-chrome-") as prof:
        profile = Path(prof)
        if not args.demo_only:
            for mode, name, w, h in (STORE_STILLS if args.store_only else STILLS):
                target = OUT / name
                print(f"[render] {name}  {w}x{h}", flush=True)
                render(mode, w, h, target, SUPERSAMPLE, profile)
                outputs.append(target)

        if args.store_only:
            # Keep promo tiles and the demo untouched, but still record them in the report.
            outputs = [OUT / name for _, name, _, _ in STILLS] + [OUT / "demo.gif", OUT / "demo.mp4"]

        if not args.stills_only and not args.store_only:
            print(f"[render] demo frames  1..{DEMO_FRAMES} @ {DEMO_W}x{DEMO_H}", flush=True)
            with tempfile.TemporaryDirectory(prefix="jsai-frames-") as frame_tmp:
                FRAMES = Path(frame_tmp)
                for f in range(DEMO_FRAMES):
                    render("demo", DEMO_W, DEMO_H, FRAMES / f"frame_{f:03d}.png", 1, profile, f)
                    if (f + 1) % 12 == 0:
                        print(f"          {f + 1}/{DEMO_FRAMES}", flush=True)
                gif, mp4 = encode_demo()
                outputs.extend([gif, mp4])

    report = verify(outputs)
    (SRC / "validation.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    print("\n[verify]")
    for name, info in report.items():
        detail = info.get("size") or info.get("stream", "")
        print(f"  {name:32s} {str(detail):70s} {info['kib']:>9.1f} KiB")

    expected = {name for _, name, _, _ in STILLS} | {"demo.gif", "demo.mp4"}
    if set(report) != expected:
        print(f"ERROR: missing outputs: {expected - set(report)}", file=sys.stderr)
        return 1
    for _, name, w, h in STILLS:
        if report[name]["size"] != [w, h]:
            print(f"ERROR: wrong dimensions for {name}", file=sys.stderr)
            return 1
    if report["demo.gif"]["size"] != [DEMO_W, DEMO_H]:
        print("ERROR: wrong GIF dimensions", file=sys.stderr)
        return 1
    hashes = [report[name]["sha256"] for _, name, _, _ in STORE_STILLS]
    if len(set(hashes)) != len(hashes):
        print("ERROR: store screenshots are not visually distinct", file=sys.stderr)
        return 1
    print(f"All {len(hashes)} store screenshots have unique hashes.")
    print("\nAll assets verified.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
