#!/usr/bin/env python3
"""Derive native desktop icons from the MixAI artwork in build/icon_1024.png.

This script emits:

  apps/desktop/build/icon.icns      - macOS application icon
  apps/desktop/build/icon.ico       - multi-size Windows application icon
  apps/desktop/build/icon.png       - 512px Windows/Linux package icon
  apps/desktop/build/tray-icon-mac.png - transparent macOS template icon
  apps/desktop/src/assets/brand/mixai-mark.png - 320px renderer mark

Run: python3 scripts/make-icon.py
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / "apps" / "desktop" / "build"
SOURCE = BUILD / "icon_1024.png"
RENDERER_MARK = ROOT / "apps" / "desktop" / "src" / "assets" / "brand" / "mixai-mark.png"
TRAY_SOURCE = ROOT / "apps" / "desktop" / "src" / "assets" / "brand" / "iagent-mark.png"

BASE = 1024


def main() -> None:
    if not SOURCE.is_file():
        raise FileNotFoundError(f"canonical logo is missing: {SOURCE}")

    with Image.open(SOURCE) as source:
        master = source.convert("RGBA")
    if master.size != (BASE, BASE) or master.getchannel("A").getbbox() is None:
        raise ValueError("the application icon must be a nonempty 1024x1024 image")
    windows_icon = BUILD / "icon.ico"
    master.save(
        windows_icon,
        format="ICO",
        sizes=[
            (16, 16),
            (32, 32),
            (48, 48),
            (64, 64),
            (128, 128),
            (256, 256),
        ],
    )
    package_icon = BUILD / "icon.png"
    master.resize((512, 512), Image.LANCZOS).save(package_icon)
    master.resize((320, 320), Image.LANCZOS).save(RENDERER_MARK, optimize=True)

    # macOS tints template images using their alpha channel.
    with Image.open(TRAY_SOURCE) as source:
        mark = source.convert("RGBA")
    bounds = mark.getchannel("A").getbbox()
    if bounds is None:
        raise ValueError("the menu bar mark is empty")
    mark = mark.crop(bounds)
    mark.thumbnail((100, 100), Image.LANCZOS)
    tray_alpha = Image.new("L", (128, 128))
    tray_alpha.paste(mark.getchannel("A"), ((128 - mark.width) // 2, (128 - mark.height) // 2))
    tray_icon_mac = Image.new("RGBA", tray_alpha.size)
    tray_icon_mac.putalpha(tray_alpha)
    tray_icon_mac_path = BUILD / "tray-icon-mac.png"
    tray_icon_mac.save(tray_icon_mac_path)

    icns = BUILD / "icon.icns"
    iconutil = shutil.which("iconutil")
    if iconutil is None:
        master.save(icns, format="ICNS")
    else:
        with TemporaryDirectory() as temporary:
            iconset = Path(temporary) / "icon.iconset"
            iconset.mkdir()
            for size in (16, 32, 128, 256, 512):
                master.resize((size, size), Image.LANCZOS).save(iconset / f"icon_{size}x{size}.png")
                master.resize((size * 2, size * 2), Image.LANCZOS).save(
                    iconset / f"icon_{size}x{size}@2x.png"
                )
            subprocess.run(
                [iconutil, "-c", "icns", str(iconset), "-o", str(icns)], check=True
            )
    print(f"used {SOURCE}")
    print(f"wrote {windows_icon}")
    print(f"wrote {package_icon}")
    print(f"wrote {RENDERER_MARK}")
    print(f"wrote {tray_icon_mac_path}")
    print(f"wrote {icns}")


if __name__ == "__main__":
    main()
