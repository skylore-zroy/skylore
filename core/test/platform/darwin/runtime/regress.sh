#!/bin/bash
# Copy first: the historical worker suite writes next to its core tree.
set -euo pipefail
umask 077
core=$(cd "$(dirname "$0")/../../../.." && pwd -P)
repo=$(dirname "$core")
mkdir -p "$repo/验证/OS-02"
out=$(mktemp -d "$repo/验证/OS-02/regress.XXXXXX")
echo "$out"
unset SKYLORE_DOCK_E2E SKYLORE_CONVERSATION_ID CLAUDE_CODE_SESSION_ID CODEX_THREAD_ID
export HOME="$out/profile" CODEX_HOME="$out/codex" SKYLORE_HOME="$out/home" CLANG_MODULE_CACHE_PATH="$out/cache" L0_TEST_IDLE=1
mkdir "$HOME" "$CODEX_HOME" "$SKYLORE_HOME"
cp -R "$core" "$out/core"
cd "$out/core"
node --test --test-reporter=tap --test-concurrency=3 test/l0/*.test.js test/l0/*/*.test.js test/l1/*.test.js test/l2/*.test.js >"$out/current.tap"
tail -9 "$out/current.tap"
grep -E '^(not )?ok [0-9]+ - ' "$out/current.tap" >"$out/current.tests"
grep -q '^# tests 158$' "$out/current.tap"
# This digest covers the 158 ordered TAP results at 6d5d788 (OS-01.md).
echo "d9aaf60335ebfdf5df765216dc2102c47d5fd775f3aa520fad0d5c33dde4f347  $out/current.tests" | shasum -a 256 -c -
if [[ -f "$repo/验证/OS-01/compare.ZYAaCO/base.tap" ]]; then
  grep -E '^(not )?ok [0-9]+ - ' "$repo/验证/OS-01/compare.ZYAaCO/base.tap" >"$out/base.tests"
  diff -u "$out/base.tests" "$out/current.tests"
fi
