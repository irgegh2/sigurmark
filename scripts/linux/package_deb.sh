#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
APP="${1:-$ROOT/dist/SigurMark}"
OUTPUT="${2:-$ROOT/dist/SigurMark-Linux-amd64.deb}"

if [[ "$(dpkg --print-architecture)" != amd64 ]]; then
    echo 'The amd64 package must be built on an amd64 host.' >&2
    exit 1
fi

stage="$(mktemp -d)"
trap 'python3 -c "import shutil, sys; shutil.rmtree(sys.argv[1])" "$stage"' EXIT

install -d "$stage/opt" "$stage/DEBIAN"
cp -a "$APP" "$stage/opt/sigurmark"
install -d "$stage/usr/bin" "$stage/usr/share/applications" "$stage/usr/share/icons/hicolor/512x512/apps"
ln -s /opt/sigurmark/SigurMark "$stage/usr/bin/sigurmark"
install -m 0644 "$ROOT/src/sigurmark/resources/branding/icon.png" \
    "$stage/usr/share/icons/hicolor/512x512/apps/sigurmark.png"
cat > "$stage/usr/share/applications/sigurmark.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=SigurMark
Comment=Image and video annotation
Exec=/usr/bin/sigurmark
Icon=sigurmark
Terminal=false
Categories=Graphics;Utility;
DESKTOP
cat > "$stage/DEBIAN/control" <<'CONTROL'
Package: sigurmark
Version: 3.0.0
Architecture: amd64
Maintainer: SigurMark Project
Depends: libc6 (>= 2.39), libgl1, libglib2.0-0t64, xdg-utils
Section: graphics
Priority: optional
Description: Create annotations and datasets from images and video
 SigurMark provides a local editor for image and video annotation.
CONTROL
dpkg-deb --root-owner-group -Zxz -z2 --build "$stage" "$OUTPUT"
