# OS-05 · 共用命令、客户端与 macOS 入口

任务依据为 `platform-delivery/skills/skylore-platform/SKILL.md` 和 `platform-delivery/skills/skylore-platform/references/T02.md`。工作区为 `platform-core/`，沿用 [OS-01](OS-01.md) 公共接口。

## Windows 接线约定

- PowerShell 入口按参数数组调用副本 `core/l0/cli.mjs`，保留工作目录、标准输入、输出 JSON、退出码及全部全局选项。命令名沿用 `skylore-team`。安装路径以 Windows 安装器实际输出为准。开发副本可直接用 `& node.exe $cli @args`，其中 $cli 是入口绝对路径。长文本和 JSON 用参数 `-` 及 UTF-8 标准输入。
- 公共选择器从 `core/src/platform/windows/index.js` 读取平铺的 CommonJS 对象，包含 OS-03 的运行时方法与三个客户端方法。客户端实现在 Windows 模块目录内，由该入口转出。函数不依赖 this。若只有 OS-03 的 `runtime/contract.js`，仍可加载运行时、执行离线 fixture，真实连接须先提供客户端方法。
- `findCLI(name)` 同步接收 codex、claude、dsh、kimi 之一，返回可运行的绝对路径或空串。`executable(file)` 同步返回布尔值，与发现和启动支持的类型一致。Windows 要区分原生程序与命令脚本，无法安全执行的脚本不列为可调用入口。
- `spawnClient(exe,args,options)` 同步返回 Node ChildProcess，保留 cwd、独立的 argv 元素、env、stdio 和 windowsHide。普通 CLI、ACP 传 group=true，Codex app-server 传 group=false。Darwin 将 group 映射为 detached。Windows 可按树回收，不需创建可见控制台。公共层不拼接 shell 命令，不附加审批、模型或权限参数。平台负责本机 PATH 补充和脚本分派。
- `trackChild(child)` 在首次持有句柄时记录身份，按同一对象重复调用须保持原证据。`terminate(child,signal,group)` 可返回 Promise。不能核实身份、部分失败或仍有未确认进程时抛错或返回明确失败。仅回收本次启动的客户端。

## macOS 命令与安装

在副本根目录使用 `./skylore`，它通过 Node 执行本副本的 `core/l0/cli.mjs`。开发环境沿用 Node 24。普通启动默认使用相邻开发 Dock，构建与原生窗口验证见 [OS-02](OS-02.md)。无界面启动使用 `--headless`。从同一 home 再次调用时会复用已运行的后台。

日常安装脚本为 `core/tools/l0/install-entry.sh`。它链接 `$HOME/.local/bin/skylore-team` 到当前副本的 CLI，链接 `${CODEX_HOME:-$HOME/.codex}/skills/skylore` 到共用 Skill，已有 `$HOME/.claude` 时也链接其中的 Skill。相同目标可重复执行。创建首个链接前逐一检查已有目标，遇到不同目标或悬空的其它链接即停止。保留用户原来的 skylore 命令。本轮安装测试只使用临时 HOME，从未向真实安装目录写入。

在副本根目录可用以下命令进行一次独立的无界面试跑。所有子命令复用同一临时 home。只在确认退出后处置本次临时目录。

```sh
scratch=$(mktemp -d)
mkdir "$scratch/中文 项目"
run_skylore_fixture() {
  ./skylore --home "$scratch/home" --fixture --headless "$@"
}
run_skylore_fixture connections
run_skylore_fixture connections --details
run_skylore_fixture open "$scratch/中文 项目"
run_skylore_fixture status
run_skylore_fixture quit
```

正式调用、PowerShell 参数传递与配置团队见[共用 Skill](../../core/skills/skylore/SKILL.md)和[连接判断](../../core/skills/skylore/references/team.md)。在 PowerShell 中项目编号变量用 `$ProjectId`。沿用 `--id`、标准输入、命令回执和按当前发起会话查询的规则。

## 查询语义

普通 `connections` 仍只返回已有入口的 `{id,name}` 数组，离线模式保留原两条样例。可选的 `connections --details` 返回所有内置候选及下列字段，不读取会话正文、访问登录服务、启动客户端或发送测试消息。带明确 PROJECT、TASK 时，读取指定项目的任务和相应成员会话元数据，使用同一实例和 worker 代次，禁止冷启动。诊断结果不包含可执行路径、模型名称、令牌、会话 ID 或任务正文。

| 字段 | 证据与边界 |
| --- | --- |
| source、discovered | local 表示本机候选，discovered 表示该 CLI 进程能发现支持的程序入口。fixture 无真实入口。后台与调用者的 PATH 可能不同。 |
| configuration、login | 有明确模型配置或受支持的本机 Codex 目录元数据时标为 model_configured。其它情况为 unknown。未验证登录时 login 保持 unknown，不将桌面登录、缓存或检测到文件视为 headless 已登录。离线模式使用 fixture 和 not_applicable。 |
| call | 默认 unverified。仅 `connections --details PROJECT TASK` 可以给出 succeeded_for_task。要求该任务有派发时间、完成时间、成功状态、明确确认送达，且成员、当前会话、路由版本、提供方相符。只表示该次有成功记录，不能证明现在必然可用。换会话、路由过期和未知送达不计。离线只返回 fixture_only 或 fixture_succeeded。 |

`connect.js` 保留 provider ID、命令参数、标准输入与回执逻辑。macOS 仍按原顺序搜索绝对 PATH 项、用户目录、Homebrew 及客户端专用路径。扩展内置 Codex 仍校验扩展身份、平台架构和包元数据。自定义 CLI、ACP、普通内置客户端与 Codex app-server 经同一启动接口，Darwin 为普通 CLI 和 ACP 建立独立进程组。原生会话保持原工作目录、绑定、模型、审批和权限传递。跟踪失败时关闭输入并等待回收，确认回收后报告 `CLIENT_TRACK_FAILED`，回收未确认时优先报告 `STOP_FAILED`。没有新增 Agent 权限、工具、网络、会话或通信限制。

## 复验与回退

从副本根目录执行以下命令。省略 `--regression` 时只跑客户端、公共契约及 T01 读取测试。

```bash
cd core
bash test/platform/clients/verify-macos.sh --regression
```

脚本使用新建的 `验证/OS-05-common/check.*`、隔离 HOME 与 CODEX_HOME，服务调用显式指定 `--home --fixture --headless`。原有 158 项在临时源码副本内运行，避免旧测试的相对输出落入其它验证目录。脚本按 OS-01 的测试顺序、结果和跳过标记对照 158 项及 3 项读取契约的 SHA-256。模拟客户端只处理本轮构造的数据，使用临时可执行文件和真实本机子进程，未调用已安装的模型客户端。

本步没有存储、协议或会话格式迁移。回退只撤回本步的客户端适配、详细查询、安装预检、Skill 和测试，保留 OS-01 的运行时选择器与传输层、OS-02 的文件兼容逻辑及 Windows 同事的模块。清理临时链接前先核对其目标与本次创建者，保留不属于本次验证的入口。无需停用或迁移现役实例。

## 2026-12-17 验证记录

macOS 26.7.3 arm64，Node v24.24.0，分支 `t02-macos-windows`，基线 `6d5d788`。执行上面的 `verify-macos.sh --regression`。证据位于 `platform-core/验证/OS-05-common/check.zC6yz7/`。

| 范围 | 通过 | 失败 | 跳过 | 证据 |
| --- | ---: | ---: | ---: | --- |
| 入口和客户端 | 20 | 0 | 0 | `clients.tap` |
| 公共运行时契约 | 7 | 0 | 0 | `contract.tap` |
| T01 读取契约 | 3 | 0 | 0 | `read.tap`、`read.tests` |
| 原有 macOS 回归 | 157 | 0 | 1 | `regression.tap`、`regression.tests` |

20 项含 macOS 临时安装与入口复用、不覆盖和预检冲突、PATH 与可执行权限、配置元数据、模拟客户端标准输入输出、原会话与审批、错误分类、身份跟踪失败、取消升级回收，以及用合成 Windows 导出对象执行的选择器和参数测试。真实运行的是 macOS 进程、文件、链接、无界面服务与离线项目。未验证真实客户端登录或模型线路，未进行付费调用。Windows 客户端入口由跨平台工程师接线，PowerShell 和原生 Windows 待实测。

原回归第 11 项真实 Dock 保留默认跳过设置，本次未开启图形环境。OS-02 已单独记录当时的原生验证。两组结果逐行与 OS-01 基线相同，读取契约 SHA-256 为 `df0c5c12e9debd5267f4554aeee962912daf782feff5e7871baabbda15a11576`，158 项为 `d9aaf60335ebfdf5df765216dc2102c47d5fd775f3aa520fad0d5c33dde4f347`。另执行了 JS、sh、Bash 语法检查与 `git diff --check`，均通过。没有接触现役 Core、T01、真实安装或运行实例，未发布或推送。

## 2026-12-17 进程回收定向复验

证据位于 `platform-core/验证/OS-05-common/reap.Q1RK1z/`。`before.tap` 和 `after.tap` 记录同两个反例在本次补差前后分别为 2 项失败和 2 项通过。两项已计入下表的客户端测试。

- macOS 实际启动隔离的 Node 进程组，组长收到 `SIGTERM` 即退出，子进程忽略该信号并持有输出管道。补差前等到子进程的 5 秒保护定时器触发才结束，耗时 5002 毫秒。补差后，普通 CLI 到 1600 毫秒仍未收到 `close` 就向原进程组发送 `SIGKILL`，实测 1603 毫秒关闭。仅对本次创建、句柄和组号匹配且尚未关闭的独立组保留此能力。两轮等待均有期限，仍未关闭则报告 `STOP_FAILED`。
- Windows 模拟使用 OS-03 的 `createContract`，注入失败的进程身份查询和模拟句柄。补差前只返回 `CLIENT_TRACK_FAILED`。补差后，工作进程仍登记句柄，重复登记不会按 PID 重新取证，直到 `close` 才移除。未发送任务正文，未降级为按 PID 终止。调用方等待异步回收并收到 `STOP_FAILED`，其中 `reason` 为 `PROCESS_UNVERIFIED`。这条路径保留未确认状态，无法证明进程已退出。原生 Windows 待实测。

| 本轮复验 | 通过 | 失败 | 跳过 | 证据 |
| --- | ---: | ---: | ---: | --- |
| 客户端调用、权限、会话与取消 | 15 | 0 | 0 | `clients.tap` |
| 平台选择、macOS 锁进程退出、Windows 首次身份与进程树模拟 | 3 | 0 | 0 | `contract.tap` |
| 隔离工作进程断线后回收无响应 ACP 子进程 | 1 | 0 | 0 | `worker.tap` |

在 `platform-core/core/` 下用 Bash 复跑本轮 19 项。测试直接使用隔离的本机子进程、模拟句柄与离线 worker fixture，不启动已安装的后台。原有 158 项与 T01 读取契约沿用上轮记录，本轮未重跑。

```bash
set -eu
umask 077
out=$(mktemp -d "$PWD/../验证/OS-05-common/reap.XXXXXX")
mkdir "$out/profile" "$out/codex" "$out/home"
node_bin=$(node -p 'process.execPath')
run_reap_tests() {
  env -i HOME="$out/profile" CODEX_HOME="$out/codex" SKYLORE_HOME="$out/home" \
    PATH="$(dirname "$node_bin"):/usr/bin:/bin" L0_TEST_IDLE=1 \
    "$node_bin" --test --test-concurrency=1 --test-reporter=tap "$@"
}
run_reap_tests test/platform/clients/client.test.js >"$out/clients.tap"
run_reap_tests --test-name-pattern='backend is selected|Darwin lifetime lock|contract tracks first creation time' \
  test/platform/contract/runtime.test.js test/platform/windows/runtime/contract.test.js >"$out/contract.tap"
cp -R "$PWD" "$out/core"
(cd "$out/core" && run_reap_tests --test-name-pattern='worker reaps its isolated unresponsive ACP child on parent disconnect' \
  test/l0/worker/worker.test.js) >"$out/worker.tap"
grep -E '^# (tests|pass|fail|skipped|abort)' "$out"/*.tap
```
