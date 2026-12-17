#!/bin/bash
# No installed CLI, user profile, signed-in clients or live service.
set -euo pipefail
umask 077
core=$(cd "$(dirname "$0")/../../.." && pwd -P)
repo=$(dirname "$core")
[[ "$(uname -s)" == Darwin ]]
case "${1:-}" in ''|--regression) ;; *) echo 'Usage: verify-macos.sh [--regression]' >&2; exit 2;; esac
mkdir -p "$repo/验证/OS-05-common"
out=$(mktemp -d "$repo/验证/OS-05-common/check.XXXXXX")
echo "$out"
node_bin=$(node -p 'process.execPath')
isolated=(env -i HOME="$out/profile" CODEX_HOME="$out/codex" SKYLORE_HOME="$out/home"
  CLANG_MODULE_CACHE_PATH="$out/cache" PATH="$(dirname "$node_bin"):/usr/bin:/bin" L0_TEST_IDLE=1)
mkdir "$out/profile" "$out/codex" "$out/home"
suite() {
  local name=$1
  shift
  "${isolated[@]}" "$node_bin" --test --test-reporter=tap --test-concurrency=3 "$@" >"$out/$name.tap" ||
    { grep -A15 '^not ok' "$out/$name.tap" >&2; return 1; }
  echo "$name"
  tail -9 "$out/$name.tap"
}
cd "$core"
suite clients test/platform/clients/*.test.js
suite contract test/platform/contract/runtime.test.js
suite read test/platform/contract/read.test.js
compare() {
  local name=$1 digest=$2
  grep -E '^(not )?ok [0-9]+ - ' "$out/$name.tap" >"$out/$name.tests"
  echo "$digest  $out/$name.tests" | shasum -a 256 -c -
}
compare read df0c5c12e9debd5267f4554aeee962912daf782feff5e7871baabbda15a11576
if [[ "${1:-}" == --regression ]]; then
  # Historical worker fixtures write next to their own core tree.
  cp -R "$core" "$out/core"
  cd "$out/core"
  suite regression test/l0/*.test.js test/l0/*/*.test.js test/l1/*.test.js test/l2/*.test.js
  compare regression d9aaf60335ebfdf5df765216dc2102c47d5fd775f3aa520fad0d5c33dde4f347
fi
