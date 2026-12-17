#!/bin/bash
# Use a disposable source tree. Never run the OS-07 writers in earlier evidence directories.
set -euo pipefail
umask 077
[[ "$(uname -s)" = Darwin ]] || { echo 'macOS only. Use verify-windows.ps1 on Windows.' >&2; exit 2; }
root=$(cd "$(dirname "$0")/../.." && pwd -P)
cd "$root"
node_bin=$(node -p 'process.execPath')
out=$(mktemp -d "$root/验证/OS-08/run.XXXXXX")
scratch=$(mktemp -d /private/tmp/sky08-XXXXXX)
echo "$out"
# Never copy .git, user state, prior builds or run directories.
src="$scratch/copy"
mkdir "$src" "$scratch/profile" "$scratch/codex" "$scratch/tmp" "$scratch/home"
if [[ -f 验证/OS-08/files.sha256 ]]; then
  shasum -a 256 -c 验证/OS-08/files.sha256 >/dev/null
  cut -c67- 验证/OS-08/recheck/inputs.sha256 >"$scratch/names"
else
  git ls-files -co --exclude-standard -- core docs/platform skylore skylore.ps1 skylore.cmd verify-windows.ps1 >"$scratch/names"
  for p in 验证/OS-{03,03-wire,05-windows,06-windows,07-windows}; do
    for f in README.md verify-macos.sh verify.ps1 manifest.sha256; do
      if [[ -f "$p/$f" ]]; then printf '%s\n' "$p/$f" >>"$scratch/names"; fi
    done
  done
  echo '验证/OS-03-wire/results-macos-2026-12-17.txt' >>"$scratch/names"
fi
while IFS= read -r name; do
  case "$name" in
    core/*|docs/platform/OS-0[123567]*|skylore|skylore.cmd|skylore.ps1|verify-windows.ps1|验证/OS-0[3567]*/*) ;;
    *) continue ;;
  esac
  [[ -f "$name" && ! -L "$name" && "$name" != *../* ]] || exit 2
  mkdir -p "$src/$(dirname "$name")"
  cp -p "$name" "$src/$name"
  shasum -a 256 "$name" >>"$out/inputs.sha256"
done <"$scratch/names"
cd "$src"
shasum -a 256 -c "$out/inputs.sha256" >/dev/null
clean=(env -i PATH="$(dirname "$node_bin"):/usr/bin:/bin:/usr/sbin" HOME="$scratch/profile"
  TMPDIR="$scratch/tmp/" CODEX_HOME="$scratch/codex" SKYLORE_HOME="$scratch/home")
echo "headless"
if ! (cd core && "${clean[@]}" "$node_bin" tools/test/run.cjs headless) >"$scratch/runner.txt" 2>&1; then
  echo "headless failed. Inspect $scratch/runner.txt and its isolated run." >&2; exit 1
fi
run=$(head -n 1 "$scratch/runner.txt")
[[ "$run" = "$src/验证/OS-07-macos/check."?????? ]] || exit 2
cp "$run"/{coverage.tsv,baseline-158.tsv,summary.json,*.jsonl} "$out/"
tail -n +2 "$scratch/runner.txt"
echo "Windows suites on macOS"
if ! "${clean[@]}" /bin/bash 验证/OS-07-windows/verify-macos.sh >"$scratch/windows.txt" 2>&1; then
  echo "Windows host suites failed. Inspect $scratch/windows.txt and its isolated run." >&2; exit 1
fi
win=$(head -n 1 "$scratch/windows.txt")
[[ "$win" = 验证/OS-07-windows/run.?????? ]] || exit 2
mkdir "$out/windows-host"
cp "$win"/chain.json "$out/windows-host/"
for tap in "$win"/*.tap; do
  grep -E '^(ok |not ok |# (tests|pass|fail|cancelled|skipped|todo) )' "$tap" >"$out/windows-host/$(basename "$tap")"
done
tail -n +2 "$scratch/windows.txt"
cd "$root"
[[ "$scratch" = /private/tmp/sky08-?????? ]] && rm -rf -- "$scratch"
