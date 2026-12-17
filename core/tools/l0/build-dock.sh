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
icon="$contents/Resources/Skylore.icns"
if ! iconutil -c icns "$icons" -o "$icon" 2>"$temp/iconutil.log"; then
  # Some development environments can resize PNGs but cannot run the
  # system ICNS encoder. Pack the same ten PNG representations losslessly.
  cat "$temp/iconutil.log" >&2
  echo "使用已生成的 PNG 尺寸组打包 ICNS。" >&2
  "$node_bin" - "$icons" "$icon" <<'JS'
const fs=require('node:fs'),path=require('node:path')
const [, ,dir,out]=process.argv
function chunk(type,data){
  const header=Buffer.alloc(8)
  header.write(type,0,4,'ascii')
  header.writeUInt32BE(data.length+8,4)
  return Buffer.concat([header,data])
}
const parts=[]
for(const [size,standard,retina] of [[16,'icp4','ic11'],[32,'icp5','ic12'],
  [128,'ic07','ic13'],[256,'ic08','ic14'],[512,'ic09','ic10']]){
  for(const [scale,type] of [[1,standard],[2,retina]]){
    const name='icon_'+size+'x'+size+(scale===2?'@2x':'')+'.png'
    const png=fs.readFileSync(path.join(dir,name))
    if(png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||
      png.readUInt32BE(16)!==size*scale||png.readUInt32BE(20)!==size*scale)
      throw Error('Invalid icon representation: '+name)
    parts.push(chunk(type,png))
  }
}
fs.writeFileSync(out,chunk('icns',Buffer.concat(parts)))
JS
fi
sips -g format "$icon" | grep -q 'format: icns'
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
