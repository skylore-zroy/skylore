#!/bin/bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd -P)
src="$root/l0/Dock"
tests="$root/test/l0/dock"
node_bin=$(node -p 'process.execPath')
tmp=$(mktemp -d /private/tmp/skylore-dock.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/home" "$tmp/temp"
xcrun swiftc -swift-version 6 -target "$(uname -m)-apple-macosx14.0" \
  "$src/Engine.swift" "$src/Models.swift" "$src/Controller.swift" "$tests/Checks.swift" \
  -module-cache-path "$tmp/cache" -o "$tmp/checks"
for mode in normal duplicate early lost; do
  dir="$tmp/$mode"
  mkdir -p "$dir/src/l0" "$dir/l0" "$dir/基础 目录"
  cp "$tests/daemon.fixture.cjs" "$dir/src/l0/daemon.js"
  cp "$tests/cli.fixture.mjs" "$dir/l0/cli.mjs"
  env -i HOME="$tmp/home" TMPDIR="$tmp/temp/" PATH=/usr/bin:/bin \
    "$tmp/checks" "$dir" "$node_bin" "$mode"
done
