#!/bin/sh
# Start Skylore from the fixed verified installation only.
# Never falls back to files in the checkout.
set -eu
installed="$HOME/.local/share/skylore-git/bin/skylore"
if [ ! -f "$installed" ] || [ ! -x "$installed" ]; then
  echo "Skylore 尚未安装或安装已损坏：$installed 不存在或不可执行。" >&2
  echo "请先在发行仓库根目录运行 Install.command。" >&2
  exit 1
fi
if ! "$installed" init; then
  echo "Skylore 初始化失败，未启动看板。" >&2
  exit 1
fi
if ! "$installed" board; then
  echo "Skylore 看板启动失败。" >&2
  exit 1
fi
