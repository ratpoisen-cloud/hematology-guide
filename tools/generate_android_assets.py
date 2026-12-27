#!/usr/bin/env python3
"""Генерирует иконки launcher (включая adaptive icons) и splash-экраны для Capacitor Android."""

from __future__ import annotations

from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
APP_DIR = ROOT / "app" if (ROOT / "app" / "icons").is_dir() else ROOT
RES_DIR = ROOT / "android-app" / "android" / "app" / "src" / "main" / "res"

ICON_SRC = APP_DIR / "icons" / "flat-icon-512.png"
LOGO_SRC = APP_DIR / "icons" / "flat-logo.png"
BG_HEX = "#F5F5F7"
BG_RGBA = (245, 245, 247, 255)

MIPMAP_SIZES = {
    "mipmap-mdpi": (48, 108),
    "mipmap-hdpi": (72, 162),
    "mipmap-xhdpi": (96, 216),
    "mipmap-xxhdpi": (144, 324),
    "mipmap-xxxhdpi": (192, 432),
}


def make_round(img: Image.Image, size: int) -> Image.Image:
    base = img.convert("RGBA").resize((size, size), Image.Resampling.LANCZOS)
    mask = Image.new("L", (size * 4, size * 4), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, size * 4 - 1, size * 4 - 1), fill=255)
    mask = mask.resize((size, size), Image.Resampling.LANCZOS)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(base, (0, 0), mask)
    return out


def make_foreground(logo: Image.Image, canvas_size: int) -> Image.Image:
    """Размещает логотип внутри безопасной зоны ~62% для adaptive icons Android 8+."""
    canvas = Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))
    inner = int(round(canvas_size * 0.62))
    resized = logo.convert("RGBA").resize((inner, inner), Image.Resampling.LANCZOS)
    pos = ((canvas_size - inner) // 2, (canvas_size - inner) // 2)
    canvas.paste(resized, pos, resized)
    return canvas


def make_splash(logo: Image.Image, width: int, height: int) -> Image.Image:
    canvas = Image.new("RGBA", (width, height), BG_RGBA)
    logo_size = max(96, int(round(min(width, height) * 0.28)))
    resized = logo.convert("RGBA").resize((logo_size, logo_size), Image.Resampling.LANCZOS)
    pos = ((width - logo_size) // 2, (height - logo_size) // 2)
    canvas.paste(resized, pos, resized)
    return canvas.convert("RGB")


def main() -> None:
    if not RES_DIR.is_dir():
        raise SystemExit(f"Android res dir not found: {RES_DIR}")
    if not ICON_SRC.is_file() or not LOGO_SRC.is_file():
        raise SystemExit(f"Source icons not found: {ICON_SRC}, {LOGO_SRC}")

    icon_img = Image.open(ICON_SRC).convert("RGBA")
    logo_img = Image.open(LOGO_SRC).convert("RGBA")

    # 1. Иконки launcher и adaptive icon foreground
    for folder, (launcher_sz, fg_sz) in MIPMAP_SIZES.items():
        out_dir = RES_DIR / folder
        out_dir.mkdir(parents=True, exist_ok=True)
        icon_img.resize((launcher_sz, launcher_sz), Image.Resampling.LANCZOS).save(
            out_dir / "ic_launcher.png", "PNG"
        )
        make_round(icon_img, launcher_sz).save(out_dir / "ic_launcher_round.png", "PNG")
        make_foreground(logo_img, fg_sz).save(out_dir / "ic_launcher_foreground.png", "PNG")

    # 2. Фон adaptive icon в цвет приложения
    bg_xml = RES_DIR / "values" / "ic_launcher_background.xml"
    bg_xml.parent.mkdir(parents=True, exist_ok=True)
    bg_xml.write_text(
        f'<?xml version="1.0" encoding="utf-8"?>\n'
        f"<resources>\n"
        f'    <color name="ic_launcher_background">{BG_HEX}</color>\n'
        f"</resources>\n",
        encoding="utf-8",
    )

    # 3. Заменяем все стандартные синие splash.png от Capacitor на фирменный экран
    splash_count = 0
    for splash_path in sorted(RES_DIR.glob("drawable*/splash.png")):
        with Image.open(splash_path) as existing:
            w, h = existing.size
        make_splash(logo_img, w, h).save(splash_path, "PNG")
        splash_count += 1

    # 4. Проверяем наличие monochrome/anydpi-v26 XML для корректного отображения капли
    anydpi_dir = RES_DIR / "mipmap-anydpi-v26"
    if anydpi_dir.is_dir():
        adaptive_xml = (
            '<?xml version="1.0" encoding="utf-8"?>\n'
            '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
            '    <background android:drawable="@color/ic_launcher_background"/>\n'
            '    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>\n'
            "</adaptive-icon>\n"
        )
        for name in ("ic_launcher.xml", "ic_launcher_round.xml"):
            (anydpi_dir / name).write_text(adaptive_xml, encoding="utf-8")

    print(f"Generated Android icons for {len(MIPMAP_SIZES)} densities and {splash_count} splash screens.")


if __name__ == "__main__":
    main()
