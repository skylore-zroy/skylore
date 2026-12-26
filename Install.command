#!/bin/sh
# First installation of the Skylore Git edition from this checkout.
# The launcher verifies and installs into its fixed per-user location.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
launcher="$here/runtime/macos-arm64/launcher"
if [ ! -f "$launcher" ] || [ ! -x "$launcher" ]; then
  echo "Skylore 启动器不存在或不可执行：$launcher" >&2
  echo "请确认这是完整的发行仓库，且脚本位于仓库根目录。" >&2
  exit 1
fi
exec "$launcher" --git-install
