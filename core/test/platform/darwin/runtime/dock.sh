#!/bin/bash
# Prepare compiles under the isolated repository. Only 'run' uses AppKit.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd -P)
root=$(cd "$here/../../../.." && pwd -P)
repo=$(dirname "$root")
src="$root/l0/Dock"
tests="$root/test/l0/dock"
node_bin=$(node -p 'process.execPath')
out="$repo/验证/OS-02"
bundle="$repo/构建/Skylore-L2.app"
check_bundle() {
  codesign --verify --strict "$1"
  [[ "$(plutil -extract ENGINE_ROOT raw "$1/Contents/Info.plist")" == "$root" ]]
  [[ "$(plutil -extract NODE raw "$1/Contents/Info.plist")" == "$node_bin" ]]
}
check_bundle "$bundle"
mkdir -p "$out"
if [[ "${1:-}" == prepare ]]; then
  build=$(mktemp -d "$out/dock.XXXXXX")
  echo "$build"
  app="$build/WindowCheck.app"
  mkdir -p "$build/profile" "$build/temp"
  cp -R "$bundle" "$app"
  plist="$app/Contents/Info.plist"
  plutil -replace CFBundleIdentifier -string "local.skylore.os02.$(basename "$build")" "$plist"
  plutil -replace CFBundleName -string "Skylore OS02 Check" "$plist"
  plutil -replace CFBundleDisplayName -string "Skylore OS02 Check" "$plist"
  sed '/^@main$/d' "$src/App.swift" > "$build/TestApp.swift"
  # Reuse the existing window/session assertions. Fail if the two injection
  # points drift. No production source or original test is altered.
  awk '
    /main.performClose\(nil\)/ {print "        let pending = try await submitBeforeClose(model.engine, project.id)"; a++}
    /let live: Status/ {print "        try await verifyClosedProgress(model.engine, project.id, pending)"; b++}
    {print}
    END {if(a!=1 || b!=1)exit 1}' "$tests/WindowDriver.swift" >>"$build/TestApp.swift"
  cat "$here/WindowActivity.swift" >>"$build/TestApp.swift"
  swift=(xcrun swiftc -swift-version 6 -target "$(uname -m)-apple-macosx14.0" -module-cache-path "$build/cache"
    "$src/Engine.swift" "$src/Models.swift" "$src/Controller.swift")
  "${swift[@]}" "$build/TestApp.swift" "$src/Dashboard.swift" "$src/SessionPanel.swift" -o "$app/Contents/MacOS/Skylore-L2"
  codesign --force --sign - --timestamp=none "$app"
  check_bundle "$app"
  "${swift[@]}" "$tests/Checks.swift" -o "$build/checks"
  for mode in normal duplicate early lost; do
    dir="$build/$mode"
    mkdir -p "$dir/src/l0" "$dir/l0" "$dir/基础 目录"
    cp "$tests/daemon.fixture.cjs" "$dir/src/l0/daemon.js"
    cp "$tests/cli.fixture.mjs" "$dir/l0/cli.mjs"
    env -i HOME="$build/profile" TMPDIR="$build/temp/" PATH=/usr/bin:/bin \
      "$build/checks" "$dir" "$node_bin" "$mode" | tee -a "$build/bridge.log"
  done
  exit
fi
if [[ "${1:-}" != run || "${2:-}" != "$out"/dock.?????? || -L "$2" ]]; then
  echo 'Usage: dock.sh prepare | dock.sh run <absolute build directory printed by prepare>' >&2
  exit 2
fi
app="$2/WindowCheck.app"
check_bundle "$app"
tmp=$(mktemp -d /private/tmp/skylore-window.XXXXXX)
cleanup() {
  if [[ "$tmp" == /private/tmp/skylore-window.?????? && ! -e "$tmp/backend/runtime.json" ]]; then
    find "$tmp" -depth -delete
  else
    echo "请核对隔离后台，已保留 $tmp" >&2
  fi
}
trap cleanup EXIT
mkdir "$tmp/home" "$tmp/temp" "$tmp/project"
isolated=(env -i HOME="$tmp/home" CFFIXED_USER_HOME="$tmp/home" TMPDIR="$tmp/temp/" PATH=/usr/bin:/bin
  CODEX_HOME="$tmp/home/codex" SKYLORE_HOME="$tmp/backend")
cd "$root"
"${isolated[@]}" SKYLORE_DOCK_E2E=1 "$node_bin" --test --test-reporter=tap --test-name-pattern='real Dock owner' \
  test/l0/integration.test.js | tee "$2/owner.tap"
grep -q '^# pass 1$' "$2/owner.tap"
"${isolated[@]}" WINDOW_CHECK_ROOT="$tmp" "$app/Contents/MacOS/Skylore-L2" \
  --background --fixture --home "$tmp/backend" 2>&1 | tee "$2/window.log"
grep -q '^PASS Window CLOSED_TASK_REVIEW_AND_DELIVERY' "$2/window.log"
grep -q '^PASS Window APPKIT_QUIT_MENU' "$2/window.log"
"$node_bin" - "$root" "$tmp" <<'JS' | tee -a "$2/window.log"
const fs=require('node:fs'),assert=require('node:assert/strict')
const [, ,root,tmp]=process.argv
const {exclusively}=require(root+'/src/l0/local')
const read=file=>JSON.parse(fs.readFileSync(tmp+'/'+file))
const seen=read('observed.json'),stop=read('backend/last-stop.json')
assert.equal(stop.instanceId,seen.instanceId)
assert.equal(stop.released,true)
assert.equal(stop.quitGeneration,1)
assert.deepEqual(stop.unconfirmed,[])
assert.equal(fs.existsSync(tmp+'/backend/runtime.json'),false)
assert.equal(fs.existsSync(tmp+'/backend/control.sock'),false)
assert.equal(read('backend/runtime-index.json').projects[0].projectId,seen.projectId)
for(const name of ['backend/controller.lock','project/.skylore/worker.lock']){
  assert.ok(fs.existsSync(tmp+'/'+name))
  exclusively(tmp+'/'+name)()
}
console.log('PASS Window EXIT_RECEIPT_ENDPOINT_AND_LOCKS')
JS
