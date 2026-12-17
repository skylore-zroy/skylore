#!/bin/sh
# Only link the invoking user's command and skills. Preflight the whole set
# before the first write, so a later conflict cannot mix two installations.
set -eu
base=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
check_entry() {
  if [ -L "$2" ] && [ "$(readlink "$2")" = "$1" ]; then return; fi
  if [ -e "$2" ] || [ -L "$2" ]; then
    echo "已有入口，请核对 $2" >&2
    exit 1
  fi
}
link_entry() {
  check_entry "$1" "$2"
  if [ -L "$2" ]; then return; fi
  mkdir -p "$(dirname -- "$2")"
  ln -s "$1" "$2"
}
entries() {
  "$1" "$base/l0/cli.mjs" "$HOME/.local/bin/skylore-team"
  "$1" "$base/skills/skylore" "${CODEX_HOME:-$HOME/.codex}/skills/skylore"
  if [ -d "$HOME/.claude" ]; then
    "$1" "$base/skills/skylore" "$HOME/.claude/skills/skylore"
  fi
}
entries check_entry
entries link_entry
