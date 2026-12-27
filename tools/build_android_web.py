#!/usr/bin/env python3
"""Собирает лёгкую веб-оболочку android-app/www/ из app/ без тяжёлых PDF и страниц книг."""

from __future__ import annotations

import os
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parent.parent
APP_DIR = ROOT / "app" if (ROOT / "app" / "index.html").is_file() else ROOT
OUT_DIR = ROOT / "android-app" / "www"
REMOTE_BASE = os.getenv(
    "GEM_REMOTE_ASSETS_BASE",
    "https://hematology-guide.containerapps.ru",
).rstrip("/")

COPY_FILES = [
    "index.html",
    "manifest.json",
    "manifest-dark.json",
    "sw.js",
]

COPY_DIRS = [
    "css",
    "js",
    "icons",
    "assets",
    "data",
]


def _should_skip_image(path: Path) -> bool:
    """Оставляем обложки книг и мелкие ассеты, пропускаем постраничные сканы p001.webp."""
    name = path.name.lower()
    if name.startswith("cover"):
        return False
    # Страницы учебников имеют вид p001.webp / page_001.webp
    if name.startswith("p") and name[1:2].isdigit():
        return True
    if name.startswith("page"):
        return True
    return False


def _ignore_junk(_dir: str, names: list[str]) -> set[str]:
    return {n for n in names if n == ".DS_Store" or n.endswith(".map")}


def _write_remote_assets_script() -> None:
    script = f"""// Автоматически сгенерировано tools/build_android_web.py
// Перенаправляет тяжёлые PDF и страницы книг на Cloud.ru, оставляя оболочку и обложки локальными.
(function () {{
  const REMOTE_BASE = {REMOTE_BASE!r};
  window.GEM_REMOTE_ASSETS_BASE = REMOTE_BASE;

  function toRemoteUrl(raw) {{
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed || /^https?:\\/\\//i.test(trimmed) || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) {{
      return null;
    }}
    const normalized = trimmed.replace(/^\\.\\//, '').replace(/^\\//, '');
    if (normalized.startsWith('api/')) {{
      return REMOTE_BASE + '/' + normalized;
    }}
    if (normalized.startsWith('pdfs/')) {{
      return REMOTE_BASE + '/' + normalized;
    }}
    if (normalized.startsWith('images/')) {{
      const file = normalized.split('/').pop().toLowerCase();
      if (file.startsWith('cover')) return null;
      if ((file.startsWith('p') && /^p\\d/.test(file)) || file.startsWith('page')) {{
        return REMOTE_BASE + '/' + normalized;
      }}
    }}
    return null;
  }}

  const origXhrOpen = window.XMLHttpRequest && window.XMLHttpRequest.prototype.open;
  if (origXhrOpen) {{
    window.XMLHttpRequest.prototype.open = function (method, url, ...rest) {{
      if (typeof url === 'string') {{
        const remote = toRemoteUrl(url);
        if (remote) return origXhrOpen.call(this, method, remote, ...rest);
      }}
      return origXhrOpen.call(this, method, url, ...rest);
    }};
  }}

  const origFetch = window.fetch ? window.fetch.bind(window) : null;
  if (origFetch) {{
    window.fetch = function (input, init) {{
      if (typeof input === 'string') {{
        const remote = toRemoteUrl(input);
        if (remote) return origFetch(remote, init);
      }} else if (input instanceof Request) {{
        const url = input.url || '';
        const localPrefix = window.location.origin + '/';
        if (url.startsWith(localPrefix)) {{
          const remote = toRemoteUrl(url.slice(localPrefix.length));
          if (remote) return origFetch(new Request(remote, input), init);
        }}
      }}
      return origFetch(input, init);
    }};
  }}

  function rewriteImg(el) {{
    if (!el || el.tagName !== 'IMG') return;
    const src = el.getAttribute('src');
    const remote = toRemoteUrl(src);
    if (remote && el.getAttribute('src') !== remote) {{
      el.setAttribute('src', remote);
    }}
  }}

  const observer = new MutationObserver((mutations) => {{
    for (const m of mutations) {{
      if (m.type === 'attributes' && m.attributeName === 'src') {{
        rewriteImg(m.target);
      }} else if (m.type === 'childList') {{
        m.addedNodes.forEach((node) => {{
          if (!node || node.nodeType !== 1) return;
          if (node.tagName === 'IMG') rewriteImg(node);
          node.querySelectorAll?.('img[src]').forEach(rewriteImg);
        }});
      }}
    }}
  }});

  observer.observe(document.documentElement, {{
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['src'],
  }});
}})();
"""
    (OUT_DIR / "android-assets.js").write_text(script, encoding="utf-8")


def main() -> None:
    if OUT_DIR.exists():
        shutil.rmtree(OUT_DIR)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    for filename in COPY_FILES:
        src = APP_DIR / filename
        if src.exists():
            shutil.copy2(src, OUT_DIR / filename)

    for dirname in COPY_DIRS:
        src = APP_DIR / dirname
        if src.exists():
            shutil.copytree(src, OUT_DIR / dirname, ignore=_ignore_junk)

    images_src = APP_DIR / "images"
    images_dst = OUT_DIR / "images"
    if images_src.exists():
        for path in images_src.rglob("*"):
            if path.is_dir() or path.name == ".DS_Store":
                continue
            if _should_skip_image(path):
                continue
            rel = path.relative_to(images_src)
            target = images_dst / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, target)

    _write_remote_assets_script()

    index_path = OUT_DIR / "index.html"
    if index_path.exists():
        html = index_path.read_text(encoding="utf-8")
        inject = '  <script src="./android-assets.js"></script>\n</head>'
        if "android-assets.js" not in html and "</head>" in html:
            html = html.replace("</head>", inject, 1)
            index_path.write_text(html, encoding="utf-8")

    total_bytes = sum(p.stat().st_size for p in OUT_DIR.rglob("*") if p.is_file())
    print(f"Prepared {OUT_DIR} ({total_bytes / (1024 * 1024):.1f} MB) with remote assets -> {REMOTE_BASE}")


if __name__ == "__main__":
    main()
