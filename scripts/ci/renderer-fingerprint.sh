#!/usr/bin/env bash
# Prints what renders the screens: browser build and hash, fonts and font matching.
# Recorded with the approved baseline and in every CI run, so a visual result can be
# traced to the exact renderer (ISS-042). Read-only; prints nothing secret.
set -uo pipefail
browsers="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"
echo "os: $(. /etc/os-release && echo "$PRETTY_NAME")"
echo "node: $(node --version)"
echo "playwright: $(node -p "require('playwright/package.json').version" 2>/dev/null)"
for f in "$browsers"/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell "$browsers"/chromium-*/chrome-linux64/chrome; do
  [ -x "$f" ] || continue
  echo "browser: $("$f" --version 2>/dev/null | tr -d '\n') sha256=$(sha256sum "$f" | cut -c1-64) ($(basename "$f"))"
done
for p in fontconfig fonts-inter fonts-dejavu-core fonts-liberation fonts-noto-color-emoji tesseract-ocr; do
  echo "package: $p $(dpkg-query -W -f='${Version}' "$p" 2>/dev/null || echo 'not installed')"
done
for f in /usr/share/fonts/opentype/inter/Inter-Regular.otf /usr/share/fonts/opentype/inter/InterDisplay-Regular.otf; do
  [ -f "$f" ] && echo "font: $(basename "$f") sha256=$(sha256sum "$f" | cut -c1-64)"
done
echo "text rendering: $(fc-match -v Inter 2>/dev/null | grep -E '^\s+(antialias|hinting|hintstyle|rgba|lcdfilter):' | tr -s ' \t\n' ' ')"
for family in Inter "Inter Display" sans-serif monospace system-ui; do
  echo "fc-match $family: $(fc-match "$family" 2>/dev/null)"
done
