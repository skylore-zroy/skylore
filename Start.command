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
if ! "$installed" board; then
  echo "Skylore 看板启动失败。" >&2
  echo "本机有多个项目时，请在交互终端运行 Skylore 按提示选择，或用 --project <名称> 指定项目。" >&2
  exit 1
fi
