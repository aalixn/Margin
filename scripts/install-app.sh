#!/bin/bash
# Builds the personal edition, Margin-solo.app (runs on your own Claude subscription), and puts it in
# Applications/Margin-solo/. It has its own name, so it can sit next to the public Margin.app download.
# Run from the project folder:  npm run install-app
set -e
cd "$(dirname "$0")/.."
PROJECT="$PWD"
NAME="Margin-solo"

ARCH="$(uname -m)"
if [ "$ARCH" = "arm64" ]; then BUILD_ARCH="--arm64"; OUT="dist/mac-arm64"; else BUILD_ARCH="--x64"; OUT="dist/mac"; fi

echo "→ Building $NAME.app…"
rm -rf dist
npx electron-builder --mac dir $BUILD_ARCH \
  -c.productName="$NAME" -c.appId=com.aalixn.margin.solo \
  -c.extraMetadata.productName="$NAME" -c.extraMetadata.marginSource="$PROJECT" \
  -c.mac.identity=null

APP="$OUT/$NAME.app"
echo "→ Signing for this Mac…"
codesign --force --deep --sign - "$APP"

ROOT="/Applications"
[ -w "$ROOT" ] || { ROOT="$HOME/Applications"; mkdir -p "$ROOT"; }
DEST="$ROOT/$NAME"
mkdir -p "$DEST"

# Older builds installed the personal edition as Applications/Margin.app. Remove that copy (only if it is
# a personal build: those point back at a project folder) so the name is free for the public download.
OLD="$ROOT/Margin.app"
if [ -d "$OLD" ] && grep -q '"marginSource"' "$OLD/Contents/Resources/app/package.json" 2>/dev/null; then
  echo "→ Removing the old personal build at $OLD…"
  osascript -e 'quit app "Margin"' >/dev/null 2>&1 || true
  sleep 1
  rm -rf "$OLD"
fi

echo "→ Installing to $DEST…"
osascript -e "quit app \"$NAME\"" >/dev/null 2>&1 || true
rm -rf "$DEST/$NAME.app"
ditto "$APP" "$DEST/$NAME.app"
xattr -cr "$DEST/$NAME.app" 2>/dev/null || true

echo "✓ $NAME is installed in $DEST. Opening it now."
echo "  Tip: right-click its Dock icon → Options → Keep in Dock."
open "$DEST/$NAME.app"
