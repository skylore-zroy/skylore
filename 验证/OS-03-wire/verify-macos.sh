#!/usr/bin/env bash
# Reproducible macOS-host (simulated Windows adapter) verification for OS-03-wire.
# Creates an isolated evidence directory under 验证/OS-03-wire/run.* and runs
# the wiring tests plus existing platform regression suites with TAP output.
set -euo pipefail
cd "$(dirname "$0")/../.."
out=$(mktemp -d "$PWD/验证/OS-03-wire/run.XXXXXX")
status=0
run() {
  local name=$1
  shift
  if node --test --test-concurrency=1 --test-reporter=tap "$@" >"$out/$name.tap" 2>"$out/$name.err"; then
    echo "PASS $name"
  else
    echo "FAIL $name"
    status=1
  fi
  grep -E '^# (tests|pass|fail|cancelled|skipped|todo) ' "$out/$name.tap" || true
}
for file in core/src/platform/windows/index.js core/src/platform/windows/adapter/*.js \
  core/test/platform/windows/contract/*.test.js core/test/platform/windows/contract/support.cjs \
  core/test/platform/windows/contract/fixtures/controller-exit.cjs; do
  node --check "$file"
done
run contract core/test/platform/windows/contract/*.test.js
run runtime core/test/platform/windows/runtime/*.test.js
run platform-contract core/test/platform/contract/*.test.js
run clients core/test/platform/windows/clients/*.test.js
echo "evidence: $out"
exit "$status"
