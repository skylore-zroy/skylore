# Skylore Core

在 macOS 或原生 Windows 本机组织多智能体开发。用户与当前对话商定目标，Delivery 负责派工与接续，成员可以直接协作，Review 按工作项核验结果。macOS 支持 Dock 和无界面后台，关闭管理窗口后任务继续。Windows 提供用户态后台和 PowerShell 入口，**原生 Windows 待实测**。

此仓库保存 Core 的独立源码快照，包括命令行、原生 Dock 宿主、会话适配、项目通信、调度、记忆和协作 Skill。双端可视化插件、旧版 VS Code 扩展、用户项目数据和编译产物均不随源码分发。

## 从源码隔离试跑

在副本根目录使用 Node.js 24 或更高版本。无需安装依赖或全局命令。请保留同一组独立运行目录和 `--fixture` 选项，避免连接日常实例。以下示例只打开新建的临时项目。

### macOS

开发目标为 macOS 14 及以上。无界面运行用 `--headless`，下面的函数仅在子 shell 内生效。

```sh
(
  set -eu
  scratch=$(mktemp -d /private/tmp/sky-demo-XXXXXX)
  mkdir "$scratch/示例 项目"
  demo_core() { ./skylore --home "$scratch/home" --fixture --headless "$@"; }
  trap 'demo_core quit' EXIT
  demo_core start
  demo_core open "$scratch/示例 项目"
  demo_core status
)
```

使用原生 Dock 时，需 Swift 6、macOS SDK 和图形会话。先运行 `./core/tools/l0/build-dock.sh`，再把上述函数中的 `--headless` 去掉，从新临时目录试跑。`构建/Skylore-L2.app` 引用此源码目录及构建时的 Node，移动副本或更换 Node 后重建。不要通过另一个同名命令退出实例。

### 原生 Windows

使用 Windows PowerShell 5.1 和 PATH 中的 `node.exe`。从副本根目录运行 `.\skylore.ps1`，也可用 `.\skylore.cmd`。带复杂引号、中文 JSON 或管道输入时优先使用 PowerShell 入口。

```powershell
$Scratch = Join-Path $env:TEMP ("sky-demo-" + [guid]::NewGuid().ToString("N"))
$ProjectDir = Join-Path $Scratch '示例 项目'
New-Item -ItemType Directory -Path $ProjectDir -ErrorAction Stop | Out-Null
$Opts = @('--home', (Join-Path $Scratch 'home'), '--fixture', '--headless')
try {
  & .\skylore.ps1 @Opts start
  if ($LASTEXITCODE -ne 0) { throw 'start failed' }
  & .\skylore.ps1 @Opts open $ProjectDir
  if ($LASTEXITCODE -ne 0) { throw 'open failed' }
  & .\skylore.ps1 @Opts status
} finally {
  & .\skylore.ps1 @Opts quit
}
```

两端均检查返回的 JSON。`open` 接收目录，后续操作使用返回的 `data.projectId`。退出应确认 `released: true`，失败时保留本例目录和回执，按[故障定位与回退](docs/platform/rollback.md)处理。`--fixture` 只用离线连接。真实派工可能消耗模型额度，`connections --details` 区分可执行文件、配置线索和具体任务的成功调用记录。DeepSeek Harness 的桌面和后台线路需分别确认。

### 接入原生对话

两平台的用户级命令与 Skill 安装均可选。先查阅[安装、卸载和数据保留](docs/platform/rollback.md)及 [Windows 入口](core/skills/skylore/references/windows.md)。安装器遇到已有不同目标会停止。更多命令、团队配置和回执处理见 [Skylore Skill](core/skills/skylore/SKILL.md)。

## 代码导航

| 目录 | 主要职责 |
| --- | --- |
| [core/l0](core/l0) 与 [core/src/l0](core/src/l0) | 本机进程、项目隔离、原生会话、命令行和 Dock |
| [core/src/platform](core/src/platform) | 平台选择、文件安全、锁、本机通信、客户端与进程管理 |
| [core/src/l1](core/src/l1) | 消息投递、回执、去重、异常监测 |
| [core/src/l2](core/src/l2) 与 [core/src/v2](core/src/v2) | 任务拆分、依赖、恢复、送审、成员协作和长期记忆 |
| [core/skills/skylore](core/skills/skylore) | 从当前对话发起项目协作与追踪任务 |
| [core/protocol](core/protocol) 与 [core/test](core/test) | 通信契约和隔离测试 |

## 验证

从仓库根目录进入测试。通用入口可在两端调用，完整 macOS 模式需先按上文构建 Dock。

```sh
node core/tools/test/run.cjs common
node core/tools/test/run.cjs macos
```

原生 Windows 在允许执行本地脚本的 PowerShell 中运行 `powershell.exe -NoProfile -File .\verify-windows.ps1`。保留源码包内的 `验证/` 脚本和清单，单独复制 Git 跟踪文件会缺少依赖。

[OS-08 交接与验证矩阵](docs/platform/OS-08.md) · [平台与 T01 兼容性](docs/platform/compatibility.md) · [回退说明](docs/platform/rollback.md)

## 维护约定

岗位和模型分级用于分工建议。Core 的改动保持 Agent 原有的工具、会话和用户授权，允许成员直接沟通。可视化缺失或掉线不能阻塞执行，也不能引入额外审批或强制汇报。

本地项目会在 `.skylore/` 下保存成员、任务、通信与记忆。提交时排除运行数据、账号凭据和本地构建产物。使用范围见 [许可说明](LICENSE.txt)。
