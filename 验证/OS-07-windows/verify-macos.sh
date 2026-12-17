#!/usr/bin/env bash
# macOS-host verification for OS-07 Windows entry: static checks, simulated
# Windows suites, OS-03/05/06 regressions and the shared-host fixture chain.
# Native Windows tests are skipped here and reported as skipped, never as
# passed. The native one-click entry is verify-windows.ps1.
set -euo pipefail
umask 077
if [[ "$(uname -s)" != Darwin ]]; then
  echo 'verify-macos.sh requires a macOS host; use verify-windows.ps1 on native Windows.' >&2
  exit 2
fi
repo=$(cd "$(dirname "$0")/../.." && pwd -P)
out=$(mktemp -d "$repo/验证/OS-07-windows/run.XXXXXX")
echo "验证/OS-07-windows/$(basename "$out")"
cd "$repo"
status=0
export SKYLORE_OS07_EVIDENCE="$out"
node --version >"$out/host.txt"
uname -sm >>"$out/host.txt" 2>/dev/null || true

for file in core/test/platform/windows/regression/*.js; do
  node --check "$file"
done
bash -n 验证/OS-07-windows/verify-macos.sh
if LC_ALL=C grep -n '[^ -~[:space:]]' verify-windows.ps1 >/dev/null; then
  echo 'FAIL: verify-windows.ps1 must stay pure ASCII' >&2
  exit 1
fi
shasum -a 256 -c 验证/OS-07-windows/manifest.sha256 >"$out/manifest.check" \
  || { cat "$out/manifest.check"; exit 1; }
echo "PASS manifest $(wc -l < 验证/OS-07-windows/manifest.sha256 | tr -d ' ') files"

temp_names() {
  find /private/tmp -maxdepth 1 -type d \
    \( -name 'skylore-os03-*' -o -name 'skylore-os05-*' -o -name 'skylore-os06-*' \
       -o -name 'skylore-os06w-*' -o -name 'skylore-os07-*' \) 2>/dev/null | sort || true
}
before=$(temp_names)
suite() {
  local name=$1 expected=$2 pass=$3 skip=$4
  shift 4
  if node --test --test-concurrency=1 --test-reporter=tap "$@" >"$out/$name.tap" 2>"$out/$name.err"; then
    :
  else
    echo "FAIL $name"
    tail -80 "$out/$name.tap" >&2
    status=1
    return 0
  fi
  local ok=1
  grep -qx "# tests $expected" "$out/$name.tap" || ok=0
  grep -qx "# pass $pass" "$out/$name.tap" || ok=0
  grep -qx "# skipped $skip" "$out/$name.tap" || ok=0
  for key in fail cancelled todo; do
    grep -qx "# $key 0" "$out/$name.tap" || ok=0
  done
  if [[ $ok -eq 1 ]]; then
    echo "PASS $name tests=$expected pass=$pass skipped=$skip"
  else
    echo "FAIL $name counts (expected tests=$expected pass=$pass skipped=$skip)"
    grep -E '^# (tests|pass|fail|cancelled|skipped|todo) ' "$out/$name.tap" || true
    status=1
  fi
}

suite resilience 18 16 2 core/test/platform/windows/resilience/*.test.js
suite regression 5 4 1 core/test/platform/windows/regression/*.test.js
suite common 6 6 0 core/test/platform/common/*.test.js
suite windows-contract 13 11 2 core/test/platform/windows/contract/*.test.js
suite windows-clients-installation 19 12 7 \
  core/test/platform/windows/clients/*.test.js \
  core/test/platform/windows/installation/*.test.js
suite windows-runtime 71 66 5 core/test/platform/windows/runtime/*.test.js

after=$(temp_names)
new_leftovers=$(comm -13 <(printf '%s\n' "$before") <(printf '%s\n' "$after") || true)
if [[ -n "$new_leftovers" ]]; then
  echo "FAIL temporary runner directories were not cleaned up: $new_leftovers" >&2
  status=1
else
  echo 'PASS temporary runner directories cleaned: newLeftovers=0'
fi

if [[ $status -eq 0 ]]; then
  echo 'NOTE native Windows tests were skipped on this macOS host; native Windows is not reported as passed.'
  echo 'PASS: OS-07 Windows host static, simulated, regression and portable chain checks'
else
  echo 'FAIL: see evidence above'
fi
exit "$status"
