#!/bin/sh
# Link only under the invoking user's home. Leave the existing skylore command intact.
set -eu
base=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
link_entry() {
  target=$1
  dest=$2
  if [ -L "$dest" ] && [ "$(readlink "$dest")" = "$target" ]; then return; fi
  if [ -e "$dest" ] || [ -L "$dest" ]; then
    echo "已有入口，请核对 $dest" >&2
    exit 1
  fi
  mkdir -p "$(dirname -- "$dest")"
  ln -s "$target" "$dest"
}
link_entry "$base/l0/cli.mjs" "$HOME/.local/bin/skylore-team"
link_entry "$base/skills/skylore" "${CODEX_HOME:-$HOME/.codex}/skills/skylore"
if [ -d "$HOME/.claude" ]; then
  link_entry "$base/skills/skylore" "$HOME/.claude/skills/skylore"
fi
