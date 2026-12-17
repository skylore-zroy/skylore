#!/bin/bash
# Development bundle only. Runtime source stays in the adjacent engineering tree.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd -P)
out=$(dirname "$root")/构建
app="$out/Skylore-L2.app"
node_bin="${NODE_BIN:-$(command -v node || true)}"
if [[ "$node_bin" != /* || ! -x "$node_bin" ]]; then
  echo "请用 NODE_BIN 指定可执行的 Node 绝对路径。" >&2
  exit 1
fi
node_bin=$("$node_bin" -p 'process.execPath')
mkdir -p "$out"
temp=$(mktemp -d "$out/.dock.XXXXXX")
trap 'rm -rf "$temp"' EXIT
bundle="$temp/Skylore-L2.app"
contents="$bundle/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
cp "$root/l0/Dock/Info.plist" "$contents/Info.plist"
plutil -insert ENGINE_ROOT -string "$root" "$contents/Info.plist"
plutil -insert NODE -string "$node_bin" "$contents/Info.plist"
plutil -lint "$contents/Info.plist" >&2
xcrun swiftc -swift-version 6 -target "$(uname -m)-apple-macosx14.0" -O \
  -module-cache-path "$temp/cache" -module-name SkyloreDock \
  "$root"/l0/Dock/*.swift -o "$contents/MacOS/Skylore-L2"

icons="$temp/Skylore.iconset"
mkdir "$icons"
for size in 16 32 128 256 512; do
  for scale in 1 2; do
    suffix=""
    if [[ $scale == 2 ]]; then suffix="@2x"; fi
    pixels=$((size * scale))
    sips -z "$pixels" "$pixels" "$root/media/skylore.png" \
      --out "$icons/icon_${size}x${size}${suffix}.png" >/dev/null
  done
done
iconutil -c icns "$icons" -o "$contents/Resources/Skylore.icns"
codesign --force --sign - --timestamp=none "$bundle"
codesign --verify --strict "$bundle"

# Only replace a previous build of this development app after verification.
if [[ -e "$app" || -L "$app" ]]; then
  [[ ! -L "$app" && "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" == local.skylore.l2.development ]] ||
    { echo "构建目录已有其他应用，未覆盖。" >&2; exit 1; }
  mv "$app" "$temp/previous.app"
fi
if ! mv "$bundle" "$app"; then
  if [[ -d "$temp/previous.app" ]]; then mv "$temp/previous.app" "$app"; fi
  exit 1
fi
printf '%s\n' "$app"
