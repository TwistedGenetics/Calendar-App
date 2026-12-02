#!/usr/bin/env bash
# PWA build candidate (ISS-063): writes SHA256SUMS.txt (one line per file, sorted) into the
# built folder, then zips the folder with fixed timestamps, sorted entries and no extra
# attributes, so the same build gives the same zip. Used by platform-candidates.yml.
#   bash packages/platform/tooling/pwa-zip.sh <dist dir> <out.zip>
set -euo pipefail
dist=$1
out=$2
case "$out" in /*) ;; *) out="$PWD/$out" ;; esac
rm -f "$out"
cd "$dist"
rm -f SHA256SUMS.txt
sums=$(mktemp)
find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sed 's|  \./|  |' > "$sums"
mv "$sums" SHA256SUMS.txt
chmod 644 SHA256SUMS.txt
find . -exec touch -h -d '2026-01-01T00:00:00Z' {} +
find . -type f | sed 's|^\./||' | LC_ALL=C sort | TZ=UTC zip -X -q -D "$out" -@
echo "$(wc -l < SHA256SUMS.txt) files checksummed; $(basename "$out") $(wc -c < "$out") bytes"
