# OS-07 公共测试分层与 macOS 回归

依据 `platform-delivery/skills/skylore-platform/SKILL.md` 和 `platform-delivery/skills/skylore-platform/references/T02.md`。本步接续 [OS-01](OS-01.md)、[OS-02](OS-02.md)、[OS-05 共用入口](OS-05-common.md) 与 [OS-06 专项验证](OS-06-macos.md)。

## 本轮结果

2026-12-17 在 macOS 26.7.3 arm64、Node v24.24.0、独立副本 `t02-macos-windows` 的 `6d5d788` 工作树上执行。完整记录在 [check.9mxtuH](../../验证/OS-07-macos/check.9mxtuH/)。基线用例沿用 OS-01 的原版运行记录。本轮在改后副本执行全部 158 项，包括原来默认跳过的第 11 项真实 Dock。

| 口径 | 总数 | 通过 | 失败 | 跳过 | 未运行 |
| --- | ---: | ---: | ---: | ---: | ---: |
| OS-01 原版记录 | 158 | 157 | 0 | 1 | 0 |
| 本轮原有用例 | 158 | 158 | 0 | 0 | 0 |
| 相对原版新增 | 165 | 151 | 0 | 0 | 14 |
| 本轮合计 | 323 | 309 | 0 | 0 | 14 |

完整运行选中 309 项，无取消、待办或缺项。新增数按当前测试清单相对原 158 项计算，包括此前各工作包已有的用例。本步新增其中 4 项，验证原始顺序与跳过标记、通用入口选例、漏项或替换的识别、跨平台未运行计数。本次按工程师只读核对同步补登记 OS-05 Windows 安装测试 8 项，其中 6 项静态/模拟、2 项原生；清单与磁盘 52 个测试文件一致。单独复跑与 OS-06 复用的用例均不重复累计。

| 层 | 原有 | 新增 | 本轮实际结果 |
| --- | ---: | ---: | --- |
| 通用 `common` | 59 | 16 | 在 macOS 上通过 75 项 |
| macOS 无界面 `darwin` | 98 | 42 | 通过 140 项，含 Swift 合约、Unix 套接字、POSIX 文件及进程行为 |
| 原生 `dock` | 1 | 1 | 通过 2 项 |
| Windows 模拟与静态检查 `windows-sim` | 0 | 92 | macOS 宿主通过 92 项 |
| 原生 `windows` | 0 | 14 | 本机未运行，安装与客户端 5 项、安装入口 2 项、接线 2 项、运行时 5 项 |

[原 158 项逐条对照](../../验证/OS-07-macos/check.9mxtuH/baseline-158.tsv)按 OS-01 编号列出原状态、当前层、是否选中、实际结果、文件、行号和用例名。第 1 至 49 项为 L0，第 50 至 86 项为 L1，第 87 至 158 项为 L2。[全量清单](../../验证/OS-07-macos/check.9mxtuH/coverage.tsv)中编号为空的行均为新增，`outcome=not_run` 列出 14 项原生 Windows 用例。源清单为 `core/tools/test/os01.tsv` 和 `core/tools/test/platform.tsv`。本轮核对了 52 个测试文件，Windows 目录包含 `clients`、`contract`、`installation`、`runtime` 四组，后续新增专项需另行登记。

## 如何复跑

在 `platform-core/core/` 使用 Node 24 或更高版本。以下入口直接调用本副本测试，不需要安装 Skylore 或 npm。`package.json` 提供对应的 `test:common`、`test:headless`、`test:macos`、`test:windows-sim` 和 `test:windows` 脚本，本机实际执行下列 Node 命令。无参数时 macOS 默认运行 `headless`，设置 `SKYLORE_DOCK_E2E=1` 则运行 `macos`，Windows 默认运行 `common`。可在显式模式后追加 `--list` 仅查看选择。

```sh
node tools/test/run.cjs common
node tools/test/run.cjs headless
node tools/test/run.cjs macos
node tools/test/run.cjs windows-sim
```

- `common` 单独复跑 [check.V8TYSU](../../验证/OS-07-macos/check.V8TYSU/summary.json)，75 项全部通过。入口只用 Node 内置模块，以参数数组调用当前 Node，禁用 shell。macOS 宿主的入口 PATH 只包含 Node 所在目录。混合文件按完整用例名选取共用部分，不调用 Swift、Dock、安装脚本或 macOS 进程信号用例。CLI 和存储通过宿主实现运行，Windows 上的 ACL 等仍需要该平台能力。两种宿主选例相同，实际仅在 macOS 跑过。
- `headless` 单独复跑 [check.4yC1j5](../../验证/OS-07-macos/check.4yC1j5/summary.json)，307 项全部通过，原有 157 项、新增 150 项。与完整运行逐项比较，仅排除两项真实 Dock，连同 14 项原生 Windows 共 16 项未运行。保留 Swift 6 类型检查，旧测试中全局禁用子进程的离线桩会阻断 Windows 的 ACL 检查，仍列入 macOS 组，未放宽桩的约束。
- `macos` 需图形会话和本副本的 `构建/Skylore-L2.app`。本轮复用 OS-02 的开发构建，在启动前验证代码签名和 Info.plist 中的引擎、Node 路径。缺少匹配构建时在本副本执行 `./tools/l0/build-dock.sh`，检查失败会中止并标明未运行项。
- `windows-sim` 单独复跑 [check.BoDUj0](../../验证/OS-07-macos/check.BoDUj0/summary.json)，92 项全部通过。原生 Windows 待实测。Windows 主机可在 PowerShell 的 `platform-core/core/` 中执行 `node .\tools\test\run.cjs windows`，按清单选取通用、模拟和原生 Windows 三组。按需对照 Windows 侧 `验证/OS-03/verify.ps1`、`验证/OS-03-wire/verify.ps1` 和 `验证/OS-05-windows/verify.ps1`。macOS 拒绝执行原生 Windows 模式。

每轮打印独立结果目录，macOS 写入 `platform-core/验证/OS-07-macos/check.*`，Windows 使用系统临时目录。`summary.json` 分列原有、新增、选中、全量及各层结果。`*.tap` 和 `*.jsonl` 分别为原始测试输出和 Node 事件，批次名用于组织运行，分层以 TSV 和汇总为准。混合文件只过滤未选的用例。已选用例如有跳过、缺失、失败、取消、待办或出现重名、替换、额外结果，入口以非零退出。新增文件和用例需登记到清单，完整离线对照会检查测试文件集合。

## 历史证据与验证边界

主入口校验 OS-01 原始用例名、顺序、跳过标记及三项 T01 读取用例的规范化摘要，与每次运行的文件和用例名逐一配对。它无需读取旧验证目录。保留历史记录时，可在 `platform-core/core/` 额外运行以下命令。新跑的完整记录请替换为对应目录名。

```sh
node tools/test/compare.cjs check.9mxtuH
shasum -a 256 -c ../验证/OS-07-macos/check.9mxtuH/test-source.sha256
```

清单同步前的 `check.XoHTy4`、`check.xbwHim`、`check.5xGhqF` 等目录保留作历史记录，不再作为当前完整对照入口。[离线对照结果](../../验证/OS-07-macos/check.9mxtuH/comparison.json)直接核对 `验证/OS-01/compare.ZYAaCO/base.tap`、`验证/OS-01/read.nUcGXz/base.tests` 和 `验证/OS-06-macos/check.Y6Jyki/`。OS-06 的 21 个用例均在本轮通过，8 条观察值逐条相同，8 份测试文件和 7 份权限、调度及通信相关文件与 OS-06 记录的摘要一致。

- 原生 Dock 两例实际启动签名应用，检查并发单实例、CLI 退出后后台存活、隔离项目工作进程恢复、停止与套接字清理。OS-02 的窗口交互记录另存，本轮未重做界面操作。
- 无界面后台、CLI、Unix 套接字和工作进程均在本机实际运行。管理协议 v1、历史项目导入、会话及回执恢复通过。启用 20 轮本地读取及 60 秒空闲检查。4 次并发启动、3 次打开、3 次同号提交只产生 1 个控制器、1 个工作进程和 1 个任务。文件及环境冲突分别排队，独立写入并发峰值均为 2。
- 对端和审批使用离线模拟。两次重启后，命令落盘和领取后未发出两例的调用数均从 0 到 1，已收未确认保持 1 次，成果已提交从 3 到 7 次只执行下游。断线时回收无响应 ACP 子进程，未知送达不重投。真实模型、真实登录和外部工具调用未测试。
- T01 三例由本副本 CLI 读取合成项目，覆盖事件游标、项目身份、回执、任务及会话绑定、`task.command` 中的 `progress.read`、`mine` 与 `l2.mine` 的会话和项目隔离及正式编号 `displayNo`。未启动或写入 T01。
- 入口使用隔离的用户目录、临时项目和独立 `--home`，以 `--fixture` 启动后台。原第 13 项故意向已有的隔离 fixture 发出一次缺少该标记的请求，断言 `MODE_MISMATCH` 且无任务写入。旧 worker 测试已改用本轮临时目录。首轮采集 `capture.5bURWL` 中第 2 项 Swift 驱动在长临时路径下异常退出，第 11 项按默认跳过。改用独立短临时路径后，类型检查和完整回归均通过，采集记录未并入最终结果。

回退时仅撤回本步的 `core/package.json` 测试脚本和 `core/test/l0/worker/worker.test.js` 临时目录调整，移除 `core/tools/test/`、`core/test/platform/darwin/regression/` 及本步文档即可。保留其他工作包的改动和证据。未修改生产实现、现役实例、安装目录或 T01，未发布或推送。
