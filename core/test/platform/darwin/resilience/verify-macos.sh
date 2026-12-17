#!/bin/bash
# Run from the isolated checkout. Only the final, opt-in suite starts AppKit.
set -euo pipefail
umask 077
[[ "$(uname -s)" == Darwin ]]
case "${1:-}" in ''|--dock) ;; *) echo 'Usage: verify-macos.sh [--dock]' >&2; exit 2;; esac
core=$(cd "$(dirname "$0")/../../../.." && pwd -P)
repo=$(dirname "$core")
node_bin=$(node -p 'process.execPath')
mkdir -p "$repo/验证/OS-06-macos"
out=$(mktemp -d "$repo/验证/OS-06-macos/check.XXXXXX")
echo "$out"
mkdir "$out/base" "$out/profile" "$out/home" "$out/codex"
cd "$repo"
{
  git rev-parse 6d5d788^{commit}
  git branch --show-current
  sw_vers -productVersion
  uname -m
  "$node_bin" -v
} >"$out/host.txt"
git archive 6d5d788 core | tar -xf - -C "$out/base"
base="$out/base/core"
rel=test/platform/darwin/resilience
mkdir -p "$base/test/platform/darwin"
cp -R "$core/test/platform/common" "$base/test/platform/common"
cp -R "$core/$rel" "$base/$rel"
suite() {
  local name=$1 expected=$2 dock=$3
  shift 3
  env -i HOME="$out/profile" CODEX_HOME="$out/codex" SKYLORE_HOME="$out/home" \
    PATH="$(dirname "$node_bin"):/usr/bin:/bin" SKYLORE_DOCK_E2E="$dock" \
    "$node_bin" --test --test-reporter=tap --test-concurrency=1 "$@" >"$out/$name.tap" 2>&1 ||
    { tail -90 "$out/$name.tap" >&2; return 1; }
  grep -E '^ok [0-9]+ - ' "$out/$name.tap" >"$out/$name.tests"
  grep -qx "# tests $expected" "$out/$name.tap"
  grep -qx "# pass $expected" "$out/$name.tap"
  for key in fail cancelled skipped todo; do grep -qx "# $key 0" "$out/$name.tap"; done
  echo "$name $expected passed"
}
for version in base current; do
  if [[ "$version" == base ]]; then cd "$base"; else cd "$core"; fi
  suite "$version-scheduling" 4 0 test/platform/common/scheduling.test.js
  suite "$version-runtime" 10 0 test/platform/common/lifecycle.test.js "$rel/crash.test.js" "$rel/transport.test.js"
done
for group in scheduling runtime; do
  diff -u "$out/base-$group.tests" "$out/current-$group.tests" >"$out/$group.diff"
  for version in base current; do
    grep -E '^# (4 starts |accepted /|claimed /|received /|work-committed /|daemon SIGKILL|file /|environment /)' \
      "$out/$version-$group.tap" >"$out/$version-$group.observed"
  done
  diff -u "$out/base-$group.observed" "$out/current-$group.observed" >"$out/$group-observed.diff"
done
# Capture policy provenance separately from the request/response assertions.
for source in media/routing.js src/core.js src/v2/adapter.js src/v2/scheduler.js \
  src/v2/permissions.js src/l2/mail.js src/l2/prompts.js; do
  cmp "$base/$source" "$core/$source"
  shasum -a 256 "$source" >>"$out/unchanged.sha256"
done
# Offline peer transports exercise the actual OS-05 argv, policy and escalation paths.
suite clients 6 0 --test-name-pattern='Claude and DeepSeek|Kimi ACP|Codex stdio|conflicting Codex access|group leader exits' \
  test/platform/clients/client.test.js
if [[ "${1:-}" == --dock ]]; then
  suite dock 1 1 "$rel/dock.test.js"
fi
shasum -a 256 test/platform/common/* "$rel"/* >"$out/harness.sha256"
echo 'PASS: identical test names and outcomes for all 14 baseline comparisons'
