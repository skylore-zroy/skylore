# 用户入口、卸载与安全回退

任务依据为 `platform-delivery/skills/skylore-platform/SKILL.md` 和 `platform-delivery/skills/skylore-platform/references/T02.md`。所有示例从 `platform-core/` 根目录开始。直接运行源码无需安装，参见[隔离试跑](../../README.md)。安装器把入口指向当前源码，移动或替换源码之前先核对依赖该目录的命令和 Skill。

## macOS

用户级安装器为 `./core/tools/l0/install-entry.sh`。它预检整组目标，创建 `$HOME/.local/bin/skylore-team` 指向 `core/l0/cli.mjs` 的符号链接，并在 `CODEX_HOME`（默认 `$HOME/.codex`）和已存在的 `$HOME/.claude` 下链接 `skills/skylore`。同目标可重复执行，不同目标会中止。不会安装 Dock，构建方式见 README。

以下演练使用全新的用户目录。没有独立的 macOS 卸载器。只移除本例新建且目标仍完全相同的链接。日常环境要先查安装前记录，同目标的旧链接也应保留。

```sh
(
  set -eu
  base=$(pwd -P)
  scratch=$(mktemp -d /private/tmp/sky-entry-XXXXXX)
  export HOME="$scratch/profile" CODEX_HOME="$scratch/codex"
  mkdir -p "$HOME/.claude" "$scratch/临时 项目"
  ./core/tools/l0/install-entry.sh
  entry="$HOME/.local/bin/skylore-team"
  entry_test() { "$entry" --home "$scratch/runtime" --fixture --headless "$@"; }
  trap 'entry_test quit' EXIT
  entry_test open "$scratch/临时 项目"
  entry_test status
  entry_test quit
  trap - EXIT
  remove_demo_link() {
    [ -L "$1" ] && [ "$(readlink "$1")" = "$2" ] || return 1
    unlink "$1"
  }
  remove_demo_link "$entry" "$base/core/l0/cli.mjs"
  remove_demo_link "$CODEX_HOME/skills/skylore" "$base/core/skills/skylore"
  remove_demo_link "$HOME/.claude/skills/skylore" "$base/core/skills/skylore"
  printf '保留隔离项目供核对 %s\n' "$scratch"
)
```

## 原生 Windows

使用普通用户的 Windows PowerShell 5.1。`core\tools\windows\install-entry.ps1` 默认写 `%LOCALAPPDATA%\Skylore\bin`，安装 `skylore-team.cmd`、`.ps1`、`.mjs` 和 `install.json`。命令绝对路径写入标准输出。安装器还在 Codex 目录及已存在的 Claude 目录创建 Skill 目录联接，单独传 `-InstallDir` 只会改变命令目录。它不修改 PATH 或注册系统服务。卸载脚本会核对清单、入口哈希与联接目标，冲突时保留现场。

以下示例供原生 Windows 复验，在**新开的临时 PowerShell 会话**中运行。先隔离用户目录和两个 Skill 位置，结束后关闭该会话。沿用本机脚本执行策略。此处命令尚未在 Windows 真机执行。

```powershell
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding
$Work = Join-Path $env:TEMP ('sky-entry-' + [guid]::NewGuid().ToString('N'))
$env:USERPROFILE = Join-Path $Work 'profile'
$env:HOME = $env:USERPROFILE
$env:CODEX_HOME = Join-Path $Work 'codex'
$env:LOCALAPPDATA = Join-Path $Work 'local'
$env:APPDATA = Join-Path $Work 'roaming'
$Bin = Join-Path $Work 'bin'
$ProjectDir = Join-Path $Work '临时 项目'
$Opts = @('--home', (Join-Path $Work 'runtime'), '--fixture', '--headless')
foreach ($Dir in @($env:CODEX_HOME,$env:LOCALAPPDATA,$env:APPDATA,$ProjectDir,(Join-Path $env:USERPROFILE '.claude'))) {
  New-Item -ItemType Directory -Path $Dir -Force | Out-Null
}
$Entry = & powershell.exe -NoProfile -File .\core\tools\windows\install-entry.ps1 -InstallDir $Bin
if ($LASTEXITCODE -ne 0 -or $Entry -ne (Join-Path $Bin 'skylore-team.cmd')) { throw 'installation failed' }
try {
  & $Entry @Opts open $ProjectDir
  if ($LASTEXITCODE -ne 0) { throw 'open failed' }
  & $Entry @Opts status
  if ($LASTEXITCODE -ne 0) { throw 'status failed' }
} finally {
  & $Entry @Opts quit
  if ($LASTEXITCODE -ne 0) { throw 'verify the stop receipt before uninstalling' }
}
& powershell.exe -NoProfile -File .\core\tools\windows\uninstall-entry.ps1 -InstallDir $Bin
if ($LASTEXITCODE -ne 0) { throw 'inspect the install manifest and conflicts' }
```

安装器和卸载器本身不负责停止运行实例。只对本次创建的安装运行卸载。若清单缺失、入口被修改、联接改指或存在先前共用的链接，先保留相关文件并核对归属，勿递归删除联接目录或覆盖清单。详见 [Windows 使用说明](../../core/skills/skylore/references/windows.md)。

## 回退次序

1. **先识别实例。** 使用原副本的绝对入口、原隔离 `--home` 和相同模式读取 `status`。核对实例号、项目、工作代次与未决任务。命令写出后结果未知，先用原 `projectId` 和 `commandId` 查询回执，不另起一条同内容任务。保留已提交成果、原会话和待核实状态。
2. **只停止本例。** 使用同一入口和参数发 `quit`。核对操作号、实例和退出代次、`released=true` 及 `unconfirmed=[]`。若已离线，核对最后一次停止记录。遇 `STOP_FAILED`、`DRAIN_PENDING` 或无法确认持有者时暂停清理。不能通过删除锁、运行记录、项目目录或按进程名批量终止来解除占用。
3. **保留项目数据。** 在确认写入停止后保留隔离 home 和项目 `.skylore/` 的一致副本，保持原访问控制。备份仅供本地恢复，不能放入交接包。不要把端点、锁、挑战或授权令牌复制给另一运行实例。临时目录仅在核对归属和确认不再需要后清理。
4. **回退程序。** 若只运行了源码，停止本例后弃用该副本即可。已演练安装的，按上文撤回本例入口。macOS 如需比对原版，可以在保留 Git 基线的副本根目录执行下列命令，将原版展开到全新目录，再用全新 home 和样例项目复验。不得向当前工作树解包，不覆盖原项目。原生 Windows 原版没有同等后台，回退目标为停止使用本次入口并保留数据。
5. **核对接续。** 本次没有要求迁移项目格式。重新启用兼容的同版本副本前先在隔离样例中核对项目身份、回执、路由、会话与证据。不可让两份后台同时接管同一项目。需要恢复既有项目时另行确认操作范围。

```sh
(
  set -eu
  old=$(mktemp -d /private/tmp/sky-base-XXXXXX)
  git archive -o "$old/base.tar" 6d5d788ca66df54eb4a7a13ff13c523c8f7f5906
  mkdir "$old/source"
  tar -xf "$old/base.tar" -C "$old/source"
  printf '独立原版目录 %s/source\n' "$old"
)
```

源文件包不含 Git 历史。没有基线对象时保留当前副本及校验清单，使用已有的可信原版快照。
