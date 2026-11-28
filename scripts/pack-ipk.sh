#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP_DIR="${1:-$ROOT/webapp}"
OUT_DIR="${2:-$ROOT/dist}"
ID=$(python3 -c "import json; print(json.load(open('$APP_DIR/appinfo.json'))['id'])")
VER=$(python3 -c "import json; print(json.load(open('$APP_DIR/appinfo.json'))['version'])")
WORKDIR=$(mktemp -d)
trap 'rm -rf "$WORKDIR"' EXIT
mkdir -p "$OUT_DIR" "$WORKDIR/data/usr/palm/applications/$ID" "$WORKDIR/control"
cp -a "$APP_DIR"/. "$WORKDIR/data/usr/palm/applications/$ID"/
SIZE=$(du -sk "$WORKDIR/data" | cut -f1)
cat > "$WORKDIR/control/control" << CTL
Package: $ID
Version: $VER
Section: misc
Priority: optional
Architecture: all
Installed-Size: $SIZE
Maintainer: PWall <pwall@local>
Description: PWall webOS fullscreen shuffle player
CTL
echo "2.0" > "$WORKDIR/debian-binary"
(cd "$WORKDIR/control" && tar czf "$WORKDIR/control.tar.gz" .)
(cd "$WORKDIR/data" && tar czf "$WORKDIR/data.tar.gz" .)
OUT_IPK="$OUT_DIR/${ID}_${VER}_all.ipk"
(cd "$WORKDIR" && ar r "$OUT_IPK" debian-binary control.tar.gz data.tar.gz)
cp "$OUT_IPK" "$OUT_DIR/PWall.ipk"
ls -lh "$OUT_DIR/PWall.ipk"
