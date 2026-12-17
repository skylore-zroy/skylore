#!/bin/bash
# Compare the exact historical suite in independent source trees. Never use
# an installed CLI, default runtime home, or the other tree's Dock bundle.
set -euo pipefail
core=$(cd "$(dirname "$0")/../../.." && pwd -P)
repo=$(dirname "$core")
cd "$repo"
base=6d5d788ca66df54eb4a7a13ff13c523c8f7f5906
mkdir -p "$repo/验证/OS-01"
out=$(mktemp -d "$repo/验证/OS-01/compare.XXXXXX")
printf 'TAP reports: %s\n' "$out"
run=$(mktemp -d /private/tmp/skylore-os01.XXXXXX)
printf 'Temporary source trees: %s\n' "$run"
unset SKYLORE_DOCK_E2E SKYLORE_CONVERSATION_ID CLAUDE_CODE_SESSION_ID CODEX_THREAD_ID
case "${1:-}" in
  --dock) export SKYLORE_DOCK_E2E=1;;
  '') ;;
  *) echo 'Usage: compare-macos.sh [--dock]' >&2; exit 2;;
esac
mkdir "$run/base" "$run/current"
git archive "$base" core | tar -xf - -C "$run/base"
cp -R "$core" "$run/current/core"
mkdir -p "$run/base/core/test/platform/contract"
cp "$core/test/platform/contract/read.test.js" "$run/base/core/test/platform/contract/"
for version in base current; do
  (
    cd "$run/$version/core"
    export HOME="$run/$version/profile" CODEX_HOME="$run/$version/codex" SKYLORE_HOME="$run/$version/home"
    export CLANG_MODULE_CACHE_PATH="$run/cache" L0_TEST_IDLE=1
    mkdir -m 700 "$HOME" "$CODEX_HOME" "$SKYLORE_HOME"
    if [[ -n "${SKYLORE_DOCK_E2E:-}" ]]; then ./tools/l0/build-dock.sh; fi
    node --test --test-reporter=tap --test-concurrency=3 test/l0/*.test.js test/l0/*/*.test.js test/l1/*.test.js test/l2/*.test.js >"$out/$version.tap"
    tail -9 "$out/$version.tap"
    node --test --test-reporter=tap test/platform/contract/read.test.js >"$out/$version-read.tap"
    tail -9 "$out/$version-read.tap"
    grep -E '^(not )?ok [0-9]+ - ' "$out/$version.tap" >"$run/$version.tests"
  )
done
diff -u "$run/base.tests" "$run/current.tests"
grep -q '^# tests 158$' "$out/base.tap"
if [[ "$run" == /private/tmp/skylore-os01.?????? ]]; then
  rm -rf -- "$run"
fi
