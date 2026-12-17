#!/bin/bash
# Explicit graphical test. Launch one isolated, uniquely named development app.
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd -P)
src="$root/l0/Dock"
tests="$root/test/l0/dock"
node_bin=$(node -p 'process.execPath')
tmp=$(mktemp -d /private/tmp/skylore-window.XXXXXX)
cleanup() {
  if [[ "$tmp" == /private/tmp/skylore-window.?????? && ! -e "$tmp/backend/runtime.json" ]]; then
    find "$tmp" -depth -delete
  else
    echo "临时后台仍在运行，已保留 $tmp" >&2
  fi
}
trap cleanup EXIT
app="$tmp/WindowCheck.app"
contents="$app/Contents"
mkdir -p "$tmp/home" "$tmp/temp" "$tmp/project" "$contents/MacOS" "$contents/Resources"
cp "$src/Info.plist" "$contents/Info.plist"
plutil -replace CFBundleIdentifier -string "local.skylore.windowcheck.$(basename "$tmp")" "$contents/Info.plist"
plutil -replace CFBundleName -string "Skylore Window Check" "$contents/Info.plist"
plutil -replace CFBundleDisplayName -string "Skylore Window Check" "$contents/Info.plist"
plutil -insert ENGINE_ROOT -string "$root" "$contents/Info.plist"
plutil -insert NODE -string "$node_bin" "$contents/Info.plist"
cp "$root/../构建/Skylore-L2.app/Contents/Resources/Skylore.icns" "$contents/Resources/"
sed '/^@main$/d' "$src/App.swift" > "$tmp/TestApp.swift"
cat "$tests/WindowDriver.swift" >> "$tmp/TestApp.swift"
xcrun swiftc -swift-version 6 -target "$(uname -m)-apple-macosx14.0" "$tmp/TestApp.swift" \
  "$src/Engine.swift" "$src/Models.swift" "$src/Controller.swift" "$src/Dashboard.swift" \
  "$src/SessionPanel.swift" -o "$contents/MacOS/Skylore-L2"
codesign --force --sign - --timestamp=none "$app"
env -i HOME="$tmp/home" CFFIXED_USER_HOME="$tmp/home" TMPDIR="$tmp/temp/" PATH=/usr/bin:/bin \
  WINDOW_CHECK_ROOT="$tmp" "$contents/MacOS/Skylore-L2" --background --fixture --home "$tmp/backend"
"$node_bin" - "$root" "$tmp" <<'JS'
const fs = require('node:fs')
const assert = require('node:assert/strict')
const [, , root, tmp] = process.argv
const { exclusively } = require(root + '/src/l0/local')
const read = file => JSON.parse(fs.readFileSync(tmp + '/' + file))
const seen = read('observed.json')
const stop = read('backend/last-stop.json')
assert.equal(stop.instanceId, seen.instanceId)
assert.equal(stop.released, true)
assert.equal(stop.quitGeneration, 1)
assert.equal(fs.existsSync(tmp + '/backend/runtime.json'), false)
assert.equal(fs.existsSync(tmp + '/backend/control.sock'), false)
assert.equal(read('backend/runtime-index.json').projects[0].projectId, seen.projectId)
for (const name of ['backend/controller.lock', 'project/.skylore/worker.lock']) {
  assert.ok(fs.existsSync(tmp + '/' + name))
  const release = exclusively(tmp + '/' + name)
  release()
}
console.log('PASS Window EXIT_RECEIPT_ENDPOINT_AND_LOCKS')
JS
