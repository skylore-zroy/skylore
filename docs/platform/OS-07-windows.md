# OS-07 Windows 一键验证与完整业务链

任务依据为 `platform-delivery/skills/skylore-platform/SKILL.md` 和 `platform-delivery/skills/skylore-platform/references/T02.md`。工作区为 `platform-core/` 的 `t02-macos-windows` 分支和 `6d5d788` 基线。本步接续 [OS-03](OS-03.md)、[OS-03-wire](OS-03-wire.md)、[OS-05-windows](OS-05-windows.md)、[OS-06-windows](OS-06-windows.md) 与 [OS-07-macos](OS-07-macos.md)。

## 1. 交付范围与边界

写入范围仅为：

| 路径 | 内容 |
| --- | --- |
| `verify-windows.ps1` | 原生 Windows 一键验证入口（纯 ASCII，Windows PowerShell 5.1 可读） |
| `core/test/platform/windows/regression/` | 3 个测试文件、`support.cjs`、`probe.cjs` |
| `docs/platform/OS-07-windows.md` | 本文件 |
| `验证/OS-07-windows/` | `verify-macos.sh`、`README.md`、`manifest.sha256`、本机结果记录与 `run.*/` 脱敏证据 |

未修改 `core/src/**`、`core/l0/**`、`api/`、现役 Core、T01、安装入口、会话/成员/调度/运行实例；未覆盖安装、未发布、未推送。新增的 `core/test/platform/windows/regression/` 文件与 OS-06 的 7 个 resilience 文件尚未登记到 `core/tools/test/platform.tsv`，该文件不在本步写入范围；本步入口用直接套件覆盖它们，不依赖登记状态。与工程师的通用调用方式已对齐为 `node tools/test/run.cjs windows`（与 OS-07-macos 文档一致），后续可由工程师把新增用例登记入清单。

## 2. 一条命令与运行层次

在原生 Windows 10/11、Node ≥24、系统自带 Windows PowerShell 5.1 的 `platform-core` 根目录执行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\verify-windows.ps1
```

默认证据目录为 `验证\OS-07-windows\run.<随机>`（纯 ASCII 源码通过字符码构造中文目录名）；也可用 `-EvidenceDir <目录>` 指定。非原生 Windows 主机直接打印 `NOT RUN` 并以退出码 2 结束，不创建证据、不把模拟记为真机通过。

脚本按 6 个检查点执行：

1. **环境与版本**：确认 `Windows_NT`/Win32NT，解析 `node.exe` 且 Node ≥24，确认运行宿主与系统 `System32\WindowsPowerShell\v1.0\powershell.exe` 为 5.1+；
2. **静态检查**：所有相关 `.ps1` 纯 ASCII（含构造中文路径的源码检查）；回归/韧性/Windows 运行时 JS 的 `node --check`；`manifest.sha256` 逐项哈希；必需交付文件、7 个 resilience 测试文件与 3 个 regression 测试文件；
3. **公共与登记目录**：调用工程师的统一入口 `node tools/test/run.cjs windows`，按清单选取 `common`、`windows-sim`、`windows` 三层并核对 `issues=0`、选择数与通过数一致、无跳过/失败/取消/待办/未运行；至少包含 native Windows 层执行；
4. **OS-06 resilience 直接套件**：7 个测试文件 18 项，要求 `tests=18 pass=18 fail=0 skipped=0` 且 18 个必测名全部通过；
5. **OS-07 regression 直接套件**：3 个测试文件 5 项（3 静态 + 1 共享路径链 + 1 原生完整链），要求 `tests=5 pass=5 fail=0 skipped=0` 且 5 个必测名全部通过；
6. **清理与证据**：临时目录快照比对无新增 `skylore-os0*`/`sky07-*` 残留；分类统计与 `summary.json` 写入证据目录，末尾打印 `CHECKPOINT 6/6 PASS ... on native Windows`。

### 2.1 退出码与失败定位

| 退出码 | 含义 |
| ---: | --- |
| 0 | 全部检查点通过 |
| 2 | 非原生 Windows 主机，`NOT RUN`（未运行任何原生项目） |
| 3 | 测试目录缺失 |
| 4 | 未找到或无法执行 Node |
| 5 | Node 版本低于 24 |
| 6 | 缺少 Windows PowerShell 5.1+ |
| 7 | 必需交付/测试/证据文件缺失 |
| 8 | 静态检查失败（ASCII、JS 语法或 manifest 哈希） |
| 10 | 统一目录套件失败 |
| 11 | OS-06 resilience 套件失败 |
| 12 | OS-07 regression/full-chain 套件失败 |
| 13 | 任何套件出现 skipped（原生 Windows 必须为 0） |
| 14 | 套件计数/TAP 摘要不一致或缺失 |
| 15 | 必测测试名缺失、失败或被跳过 |
| 16 | 临时目录新增残留 |

所有失败均在控制台以 `FAIL: CHECKPOINT x/6 ...` 开头，指出套件、退出码、TAP 计数、失败/缺失测试名或清单差异，并保留证据路径与 `summary.json`。

### 2.2 分类口径

证据 `summary.json` 的 `categories` 分别列出：

- `staticChecks`：脚本自身的静态检查项；
- `staticTests`：OS-06 `static.test.js`（2 项）与 OS-07 `static.test.js`（3 项）；
- `simulatedTests`：OS-06 `simulation.test.js`（2 项）加 `catalog` 的 `windows-sim` 层（当前 92 项，含模拟与静态检查）；
- `sharedHostTests`：`catalog` 的 `common` 层（当前 75 项）加 resilience 的共享路径用例（12 项）加 regression 共享路径链（1 项）；
- `nativeWindowsTests`：`catalog` 的 `windows` 层（当前 14 项）加 resilience 原生用例（2 项）加 regression 原生完整链（1 项）；
- `skipped`、`notRun`：原生 Windows 上必须均为 0；本机 macOS 运行的跳过项另在 `verify-macos.sh` 输出中逐套件列出。

当前登记目录下原生 Windows 预期总数：catalog 181（75+92+14）+ resilience 18 + regression 5 = 204 项测试，另有脚本自身静态检查项。当前 23 项未登记，catalog 181 与直接套件 18+5 不重叠，因此不会重复计数；若后续把这 23 项登记进 `platform.tsv` 而 `verify-windows.ps1` 仍独立执行直接套件，catalog 将增至 204，总 `tests` 会变成 204+18+5=227（重复计入 23 项），因此登记时必须同步调整入口的去重口径并复验。

## 3. 覆盖对照

| OS-03 / OS-05 / OS-06 / 业务链场景 | 断言与入口 | 层次 |
| --- | --- | --- |
| OS-03 契约与接线、命名管道认证/实例校验、锁与进程回收 | `catalog` 的 `windows-sim` 92 项与 `windows` 14 项（contract/runtime/clients/installation）；完整链另在真实命名管道上验证错误 secret `NOT_AUTHORIZED`、错误实例裸帧 `STALE_INSTANCE`/`committed:false` 且不派工 | 模拟/静态 + 原生待实测 |
| OS-05 PowerShell 安装/卸载、源码入口、客户端探测、中文空格路径 | `catalog` 中 installation/clients 套件；完整链以临时 `安装 目录`、隔离 `USERPROFILE`/`CODEX_HOME`/`.claude` 执行 `install-entry.ps1`，验证双 Skill junction、已存在不同入口不覆盖（由 OS-05 用例覆盖）、`connections`/`connections --details` 只报告 fixture 探测且不启动后台、卸载仅删除本安装条目与 junction 并保留用户数据与旧入口 | 静态/模拟 + 原生待实测 |
| OS-06 并发启动、锁冲突、断线/崩溃/恢复、中文空格、文件冲突、权限继承、成果续用、未知不重投 | resilience 18 项（simulation/files/transport/recovery/cooperation/native/static）与 catalog `common` 回归；完整链再以 4 路并发 `start` 验证单实例、3 路 `open` 归并为单 worker、两项目隔离、重启后结果/尝试/回执保持 | 模拟 + 共享路径实测（macOS）+ 原生待实测 |
| 完整业务链 | regression 原生用例：临时安装根安装 → 客户端探测 → 4 路并发启动 → 命名管道探测 → 隔离打开两个项目 → 派工（相同命令号幂等、跨项目同号独立）→ 逐项送审 → 一次 `revise` 退修（原步骤同一步骤重跑、旧 `completedResult` 与 feedback 传入）→ `delivery_ready` 交付 → 另一项目问答隔离与跨项目 `read` 返回 `NOT_FOUND` → `restart` 保留结果与回执 → `quit` 仅回收自有 daemon/worker、无关进程存活 → `uninstall` 保留用户数据 | 其中共享路径逻辑已在 macOS 的 `chain.test.js` 实测；安装/命名管道/完整链原生 Windows 待实测 |

完整链的退修由 `regression/probe.cjs` 仅在本次临时 fixture worker 内一次性返回 `revise` 与 repair `rework`，并校验第二次 work 收到的 `required.continuation.completedResult` 与审核反馈；不修改生产代码、不新增协议标志。所有用例使用独立临时目录、显式 `--home`、`--fixture` 和临时项目，清空会话标识；仅由自身 `quit` 停止记录的 daemon/worker PID，只删除自身临时目录；`verify-windows.ps1` 不调用 `Stop-Process`/`taskkill`，仅删除自己记录的 `run.cjs` 输出目录。

## 4. 本机实际结果（macOS 宿主）

2026-12-17 在 macOS 26.7.3 arm64、Node v24.24.0、分支 `t02-macos-windows` 的 `platform-core/` 执行：

```bash
bash 验证/OS-07-windows/verify-macos.sh
```

结果与证据见 `验证/OS-07-windows/results-macos-2026-12-17.txt` 及同目录最新 `run.*/`（含各套件 TAP、`chain.json`、`manifest.check`、`host.txt`）。本机实际执行退出码 0：

| 检查/套件 | 实际结果 |
| --- | --- |
| `verify-windows.ps1` 纯 ASCII、回归文件 `node --check`、`verify-macos.sh` `bash -n` | 通过 |
| `manifest.sha256` | 通过（9 个交付文件） |
| `resilience` | tests 18 / pass 16 / skipped 2 / fail 0（2 项原生 Windows 显式跳过，不计通过） |
| `regression` | tests 5 / pass 4 / skipped 1 / fail 0（3 静态 + 1 共享路径链通过；1 项原生完整链跳过） |
| `common` | tests 6 / pass 6 / skipped 0 / fail 0 |
| `windows-contract` | tests 13 / pass 11 / skipped 2 / fail 0 |
| `windows-clients-installation` | tests 19 / pass 12 / skipped 7 / fail 0 |
| `windows-runtime` | tests 71 / pass 66 / skipped 5 / fail 0 |
| 临时目录清理 | `newLeftovers=0` |

本机共执行 132 项测试：115 项通过、17 项原生 Windows 用例显式跳过、0 失败。`chain.test.js` 在本机真实运行共享路径（Darwin 后端）并通过，验证了并发启动、隔离项目、派工、逐项送审/退修/成果续用、交付、重启与退出；它**不覆盖** PowerShell 安装/卸载、真实命名管道与 Windows ACL/进程树。

**原生 Windows 待实测**：本机没有 Windows 主机，`verify-windows.ps1` 及 regression 原生完整链、OS-06/OS-03/OS-05 原生用例未在真机执行；上述跳过项未计入通过。

### 4.1 复核退回关联整改复验（r2）

独立复核确认 OS-07-windows 自身交付物成立，但指出原生一键入口 CHECKPOINT 3 调用的 `node tools/test/run.cjs windows` 的 `windows` 层包含两处会在原生 Windows 必然失败的依赖用例，导致脚本停在第 3 检查点、无法到达 204/204 声称结果。两处依赖已由对应步骤在本轮修正，OS-07 负责联验与记录更新：

- **OS-05-windows**：`core/test/platform/windows/clients/install.test.js` 与 `core/test/platform/windows/installation/native.test.js` 此前把项目目录路径 `SKYLORE_TEST_PROJECT` 传给 `lead`/`wait`/`receipt`/`read`/`restart`，而 CLI 仅按 `open` 返回的 `projectId` 查找已打开项目。修正后仅 `open` 使用目录路径，取得 `opened.projectId` 后写入 `SKYLORE_TEST_PROJECT_ID`，后续项目命令全部改用该 ID；第二项目仍以目录路径 `open`。`验证/OS-05-windows/manifest.sha256`、文档与 `results-macos-2026-12-17-r3.txt` 已更新，macOS 复验仍为 19 项中 12 通过、7 项原生跳过、0 失败。
- **OS-03**：`core/test/platform/windows/runtime/native.test.js` 此前以 `instanceId:'other-instance'` 调 `pipe.sendRequest` 却断言 `STALE_INSTANCE`，但服务端回帧携带自身实例号 `native-inst`，客户端在 `pipe.js` 先比较回帧 `instanceId` 并抛 `BAD_REPLY`。修正为客户端断言 `BAD_REPLY`，并新增 `rawPipeSend` 裸帧核对服务端 `error:'STALE_INSTANCE'`、`committed:false`、回显 `requestId` 与服务端 `instanceId`，同时断言 `dispatch` 记录只有 `native-cmd`、确认未触发派工；未改生产协议或身份检查。文档与 `验证/OS-03/results-macos-2026-12-17-remediation3.txt` 已更新，macOS 复验仍为 71 项中 66 通过、5 项原生跳过、0 失败。
- **OS-07 联验**：`verify-windows.ps1` 未改；重新核对纯 ASCII、9 个交付文件的 `manifest.sha256`、`requiredDeliveryFiles` 全部存在、`resilienceFiles` 7 个与 `regressionFiles` 5 个和磁盘一致、18 个 resilience 与 5 个 regression 必测名和测试文件标题一致、OS-05 `verify.ps1` 的 19 个必测名与 OS-03 `verify.ps1` 的 15 个必测名/期望计数（分别为 19 与 71）仍与测试文件一致；按 `platform.tsv` 只读核对统一入口在 win32 仍选中 `common=75`、`windows-sim=92`、`windows=14`（合计 181），其中 `windows` 层 14 项包含本轮修正的三个原生用例；resilience 18 与 regression 5 仍为直接套件独立核对，未登记入 `platform.tsv`，这 23 项不重复计入 catalog 181，原生 Windows 预期总数仍为 181+18+5=204 项。
- **本机复跑**：执行 `bash 验证/OS-07-windows/verify-macos.sh` 退出码 0，结果与首轮一致：132 项测试中 115 项通过、17 项原生 Windows 显式跳过、0 失败、`newLeftovers=0`；证据见 `验证/OS-07-windows/results-macos-2026-12-17-r2.txt` 与新的 `run.*/` 目录；首轮 `results-macos-2026-12-17.txt` 与 `run.LTYPNx/` 保留。
- **未执行项**：原生 Windows 上 `verify-windows.ps1`、PowerShell 安装/卸载、命名管道、ACL/Win32_Process 与完整原生业务链仍未运行，不计为通过；`core/tools/test/platform.tsv` 的 resilience/regression 登记不在本步写入范围（只读核对显示 10 个文件 23 项未登记，其中 3 项仅限原生 Windows，且存在与既有用例同名需按文件+用例名匹配、PowerShell 入口直接执行需避免重复计数的问题），留待清单维护方统一处理；复核中的失败文件名提示属可选建议，本步未改 `verify-windows.ps1`。

### 4.2 工程师目录只读核对复核与影响记录（2026-12-17）

工程师对本步新增测试的目录登记情况做了只读核对，结论与本步复算一致：

- **统一入口选择**：`catalog.inventory()` 共 323 行；在 `win32` 下 `select(..., 'windows')` 选中 181 项，分层为 `common=75`、`windows-sim=92`、`windows=14`。
- **未登记项**：OS-06 resilience 7 个测试文件 18 项与 OS-07 regression 3 个测试文件 5 项，共 23 项覆盖 10 个测试文件，按 `file+name` 核对均不在 `core/tools/test/os01.tsv` 或 `core/tools/test/platform.tsv` 中。其中 3 项仅限原生 Windows（`resilience/native.test.js` 2 项、`regression/native.test.js` 1 项）。
- **同名项**：23 项中有 8 项与既有用例同名：6 项 `resilience/recovery.test.js` 与 `darwin/resilience/crash.test.js` 同名，2 项 `resilience/cooperation.test.js` 与 `common/scheduling.test.js` 同名。`catalog.cjs` 的键、`run.cjs` 的结果匹配与历史对照均按 `file+name` 使用，登记及对照时必须继续按文件及用例名匹配，不能只按用例名。
- **重复计数影响**：当前未登记，`verify-windows.ps1` 的 catalog 181 与直接套件 resilience 18 + regression 5 不重叠，原生 Windows 预期总数仍为 204（181+18+5），不会重复计入。若后续登记 23 项进入 `platform.tsv` 而入口仍直接执行两个套件，catalog 会变为 204，`summary.json`/Checkpoint 6 的总 `tests` 会变成 204+18+5=227，重复计入 23 项；登记时须同步调整入口的去重口径（已登记项不再由直接套件重复计数）并复跑验证。本步未修改 `core/tools/test/platform.tsv`、`verify-windows.ps1` 或测试逻辑。
- **复现方式**：只读列出 `catalog.cjs` 的 `inventory()`/`select(rows,'windows','win32')` 分层计数，并把 10 个测试文件的 `test('...')` 标题按 `file+name` 与两张 TSV 比对，可复得 323/181（75+92+14）、23/10、3 项原生和 8 项同名；本步执行记录见 `验证/OS-07-windows/results-macos-2026-12-17-r3.txt`。
- **结论与未变更项**：工程师本轮只读核对未修改文件，结论成立；原生 Windows 仍待实测，跳过与未运行项不计为通过，本次仅补充记录并按交付清单更新文档哈希。

## 5. 原生 Windows 运行前提与待实测清单

前提：原生 Windows 10/11（NTFS/ReFS 常规用户目录）、Node ≥24 在 PATH、系统自带 Windows PowerShell 5.1 可用、当前用户可在测试临时目录创建 private ACL 文件/目录与命名管道、可在隔离临时目录创建 junction；无需管理员、不修改系统 PATH/服务/启动项。

真机命令：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\verify-windows.ps1
```

预期检查点：`CHECKPOINT 1/6` 至 `CHECKPOINT 6/6 PASS ... on native Windows`，退出码 0；`summary.json` 中 `skipped=0`、`notRun=0`；当前登记目录下应运行 204 项测试（181 + 18 + 5）并全部通过。待实测项：

- `verify-windows.ps1` 在 Windows PowerShell 5.1 下的解析与执行（本机仅做 ASCII 与静态结构核对）；
- PowerShell 安装/卸载、双 Skill junction、隔离环境与中文/空格路径；
- 4 路并发安装入口 `start` 的真实单实例与进程树；
- 真实命名管道接收/拒绝错误 secret 与错误实例帧；
- `NODE_OPTIONS=--require="..."` 预加载 `probe.cjs` 在原生 worker 中的一次性退修/成果续用；
- `restart`、`quit` 后 daemon/worker 退出、端点/锁清理与无关进程存活；
- 卸载只移除本安装文件并保留用户文件与既有入口；
- `node tools/test/run.cjs windows` 的 181 项登记目录（common/windows-sim/windows）在原生 Windows 全部通过；
- OS-06 resilience 18 项与 OS-07 regression 5 项在原生 Windows 全部通过。

## 6. 未覆盖与剩余风险

- 原生 Windows 真机尚未执行：不代表真机通过；所有模拟、静态与 macOS 共享路径结论不等同于 Windows ACL/命名管道/Win32_Process/PowerShell 实测。
- 真实客户端登录线路、真实模型、外部工具权限与网络未覆盖；全部使用离线 fixture 与合成传输，未授予真实工具权限。
- 非 NTFS/ReFS、域账户/漫游配置、超过 260 字符路径、安全软件拦截 PowerShell/CIM、Node `NODE_OPTIONS` 平台解析差异：未覆盖，失败时脚本以明确退出码和证据闭合。
- `core/tools/test/platform.tsv` 尚未登记 resilience 与 regression 新增文件（不在本步写入范围）；本步入口不依赖登记状态，登记后 catalog 计数会自然增加。
- 现役 Core、T01 的 `api/`、会话、成员、调度、安装与运行实例未触碰；本机未重跑真实 Dock/安装覆盖。
- OS-04、Linux、WSL、跨机协同、新增托盘：延期/不涉及。

## 7. 回退与复用

- 本步无生产代码改动、无数据迁移、无安装或发布。回退仅删除 `verify-windows.ps1`、`core/test/platform/windows/regression/`、`docs/platform/OS-07-windows.md`、`验证/OS-07-windows/`，不影响公共平台接口、Windows 运行时/接线、macOS 后端、现役 Core、T01 或运行实例。
- 失败排查时保留证据目录；按 `summary.json`、各 `*.tap`、`catalog-run.log` 与 `chain.json`/`full-chain.json` 定位；临时 `--home`、项目根和 PID 只回收本次测试创建的实例，不清理无关进程或有效锁。
- 沿用原生客户端与用户既有连接权限和审批，未新增 Agent 工具、文件、联网、会话、通信或职责限制。
