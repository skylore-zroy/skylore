# OS-06 Windows 专项验证

任务依据为 `platform-delivery/skills/skylore-platform/SKILL.md` 和 `platform-delivery/skills/skylore-platform/references/T02.md`。工作区为 `platform-core/` 的 `t02-macos-windows` 分支，沿用 [OS-01](OS-01.md) 公共运行时、[OS-02](OS-02.md) 共享文件接入、[OS-03](OS-03.md) / [OS-03-wire](OS-03-wire.md) Windows 运行时与接线、[OS-05-windows](OS-05-windows.md) 两端入口。本步只新增测试、验证入口、文档与证据；未修改生产实现。

## 1. 交付范围

写入范围仅为：

| 路径 | 内容 |
| --- | --- |
| `core/test/platform/windows/resilience/` | 7 个测试文件、`support.cjs`、`probe.cjs`、`stubborn-child.cjs` |
| `docs/platform/OS-06-windows.md` | 本文件 |
| `验证/OS-06-windows/` | `verify.ps1`、`verify-macos.sh`、`README.md`、`manifest.sha256`、结果记录与 `run.*` 证据 |

未修改 `core/src/**`、`core/l0/**`、`api/`、现役 Core、T01、安装入口或运行实例；未覆盖安装、未发布、未推送。新增测试文件尚未登记到 `core/tools/test/platform.tsv`，该文件不在本步写入范围，由 OS-07 后续步骤同步登记。

## 2. 运行层次与证据口径

本机为 macOS 26.7.3 arm64、Node v24.24.0，**没有可用的原生 Windows 主机**。因此严格区分三层：

| 层次 | 文件 | 本机实际运行 | 说明 |
| --- | --- | --- | --- |
| Windows 平台层模拟 | `simulation.test.js` | 通过 | 真实临时文件与本机套接字/命名管道映射，Windows ACL 与 Win32_Process 由 OS-03 测试适配器注入模拟 |
| 跨主机共享运行路径 | `files.test.js`、`transport.test.js`、`recovery.test.js`、`cooperation.test.js` | 在 macOS 宿主通过 | 真实 CLI、后台、worker、文件锁、本机端点、硬链接/目录链接与生产 Host/Store/调度器；在 macOS 上走 Darwin 后端，**在原生 Windows 上同一文件走 Windows 后端** |
| 原生 Windows 专用 | `native.test.js` | **跳过，待实测** | 仅 `process.platform === 'win32'` 执行，使用真实系统适配器（NTFS ACL、Win32_Process、命名管道、PowerShell 5.1 源码入口） |
| 静态一致性 | `static.test.js` | 通过 | 校验 `verify.ps1` 纯 ASCII、必测清单/数量与磁盘一致、交付清单哈希 |

本机的 16 项通过只代表模拟与跨主机/宿主路径验证，**不构成原生 Windows 通过结论**。原生 Windows 的 2 项在 macOS 上显式跳过并计入 skipped，不计为通过。

## 3. 覆盖对照

| 验收/任务场景 | 用例与断言 | 层次 |
| --- | --- | --- |
| 用户态后台单实例、锁冲突与无关并行 | `simulation.test.js` 4 路并发控制器仅 1 个获得锁，3 个 `LOCKED`，锁与端点字节不变；独立 home 可并行；`native.test.js` 4 路并发 CLI `start`、3 路 `open` 归并为单后台/单 worker，第二控制器 `LOCKED`，锁与端点不变，退出不杀无关进程 | 模拟 / 原生待实测 |
| 认证与通信 | 模拟命名管道坏 secret、错误实例号裸帧 `STALE_INSTANCE`/`committed:false` 且不触发 dispatch；部分帧不阻塞后续请求。原生真实命名管道同断言，并验证错误认证与错误实例的 `project.open` 不注册新项目 | 模拟 / 原生待实测 |
| 管道断开与未知送达不重复执行 | `simulation.test.js` 写完整请求帧后断开，仅 1 次 dispatch，后续请求正常；`transport.test.js` 真实共享端点写入 2 字节残帧与完整帧后断开，仅回执可查、单次尝试、重启后回执/尝试不变。`recovery.test.js` 在 `accepted`/`claimed`/`received` 三个时点杀 worker：`DELIVERY_UNKNOWN` 或按原命令号查回同一任务，已领取未发出保留 `retryOf`，已收到未确认保留 `unknown`/`reconciling` 与预约，两次重启后每项目仅 1 条命令、不重投 | 模拟 / 宿主共享路径；Windows 上同文件 |
| 进程崩溃、故障恢复与进程树退出 | `recovery.test.js` 在 4 个时点杀真实 fixture worker 并重启两次：旧代次停止请求 `STALE_WORKER`、会话 `currentSessionId` 保留、`claimed` 重试沿用原投递编号、`received` 保留预约且另一项目可独立完成同命令号、`work-committed` 保留原步骤/尝试/证据/结果哈希并仅追加下游（调用数 3→7）。`early ACP exit` 后未知尝试不重发；`controller death` 杀后台后 worker 经 IPC 断线回收无响应 ACP 子进程（自建 60 秒子进程只在真实进程树回收时提前消失），重取两把锁后重启保留待核实状态且不重投 | 宿主共享路径；Windows 上走真实进程树 |
| 文件别名冲突与无关并行 | `files.test.js` 在中文/空格路径下使用真实硬链接、目录链接（win32 为 NTFS junction）、大小写别名；重载 Supervisor 索引后冲突仍互斥，另一项目独立文件可并行，释放仅所有者项目解除占用，原文件内容不变。`cooperation.test.js` 生产调度器对同一文件两写入者串行、独立写入者并行（峰值 2），冲突步骤 `write_scope` 排队且各执行一次 | 宿主共享路径；Windows 上走真实 NTFS |
| 中文与空格路径 | 全部用例的 home、项目根、成员文件、临时探针路径均含中文、空格及 `&`；`native.test.js` 用中文/空格临时目录、home 与项目验证 CLI 与 PowerShell 入口 | 全部层次 |
| 项目与任务隔离 | `transport.test.js` 两项目并发打开、同命令号各自成任务、跨项目 `read` 返回 `NOT_FOUND`、重启其一不改另一 worker/尝试、会话与回执隔离；`recovery.test.js` 的 `received` 场景另验证故障期间另一项目正常完成；`files.test.js` 跨项目别名互斥 | 宿主共享路径；Windows 上同文件 |
| 会话权限继承与无新增限制 | `cooperation.test.js` 生产 Host/Store/调度/适配器（仅末端离线传输）验证 planner 无显式 `access` 时继承项目默认 `onRequest`，成员显式 `full`/`readOnly`/`autoReview` 保留，请求携带原 `nativeOptions.link` 线程、原 `access`、工具回调与逐次审批（拒绝一次、允许一次），系统提示含“沿用连接权限/岗位、对话模式和阶段不改变权限”，L2 咨询与回复各一次；未授予真实工具权限或调用模型 | 宿主共享路径；Windows 上同文件 |
| 已完成成果续用 | `cooperation.test.js` 审核退回仅改一项时 `continuation.completedResult`、原证据摘要/正文、同一步骤新尝试、独立步骤仅一次；`recovery.test.js` `work-committed` 崩溃后保留结果与证据仅继续下游；`native.test.js` 完成任务重启后结果、尝试与回执保持 | 宿主共享路径 / 原生待实测 |
| 原生权限与 PowerShell 入口 | `native.test.js` 检查私有 home、`.skylore` 目录及 `runtime.json`、`controller.lock`、`worker.lock`、`worker-owner.json`、Store 文件的真实 ACL（当前用户、protected、无重解析点）；`skylore.ps1` 经 UTF-8 管道执行隔离 `open`/`task`/`wait`/`read`/`restart`/`receipt`/`quit`，退出后进程消失、端点与锁清理、输出无 U+FFFD | 原生待实测 |

各用例均使用 `platform-core/` 副本、独立临时目录、显式 `--home` 与 `--fixture`，清空继承的会话标识；探针只在本例临时项目的离线 fixture worker 内生效，最多等待 15 秒，按事务落盘/对端接收时点注入一次性屏障。测试仅回收自己启动的进程，退出时清理自建临时目录。

## 4. 复跑命令与预期

### 4.1 macOS 宿主（模拟与共享路径）

从 `platform-core/` 执行：

```bash
bash 验证/OS-06-windows/verify-macos.sh
```

脚本生成独立的 `验证/OS-06-windows/run.*` 证据目录，先做 `node --check`、`bash -n`、`verify.ps1` 纯 ASCII 与 `manifest.sha256` 校验，再依次运行：

| 套件 | 预期 tests | 预期 pass | 预期 skipped | 失败/取消/待办 |
| --- | ---: | ---: | ---: | ---: |
| `resilience`（本步 7 个文件） | 18 | 16 | 2 | 0 |
| `common`（OS-06 公共回归） | 6 | 6 | 0 | 0 |
| `windows-contract`（OS-03-wire 回归） | 13 | 11 | 2 | 0 |
| `windows-clients-installation`（OS-05 回归） | 19 | 12 | 7 | 0 |

预期退出码 0，末尾输出 `PASS: OS-06 Windows host simulation and regression checks`，并报告新增临时目录 `newLeftovers=0`。`resilience` 跳过的 2 项必须是 `native.test.js` 的原生 Windows 用例；若其它测试被跳过或数量不符，脚本以非零退出。

也可单独运行：

```bash
cd platform-core/core
node --test --test-concurrency=1 --test-reporter=tap test/platform/windows/resilience/*.test.js
```

### 4.2 原生 Windows（真实系统复验，待实测）

在有 Node ≥24 与系统自带 Windows PowerShell 5.1 的原生 Windows 10/11 主机、`platform-core` 根目录执行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\验证\OS-06-windows\verify.ps1
```

预期检查点（非 Windows 主机退出码 2；缺文件、缺摘要、计数不符、跳过、失败、必测名缺失或临时目录残留都会打印 `FAIL:` 并非零退出）：

1. `CHECKPOINT 1/5` 确认原生 Windows、Node ≥24、PowerShell ≥5.1 与交付文件存在；
2. `CHECKPOINT 2/5` 显示 7 个测试文件、18 个必测名；
3. `CHECKPOINT 3/5` 运行全部 18 项，TAP 摘要 `tests=18 pass=18 fail=0 skipped=0 cancelled=0 todo=0`；
4. `CHECKPOINT 4/5` 核对新产生的 `skylore-os06w-*` 临时目录已清理（`newLeftovers=0`）；
5. `CHECKPOINT 5/5 PASS: tests=18 pass=18 fail=0 skipped=0 cancelled=0 todo=0 requiredTests=18 on native Windows`，退出码 0。

原生 Windows 上 `native.test.js` 的 2 项不再跳过并执行真实 ACL、Win32_Process、命名管道与 PowerShell 源码入口；其余 15 项按第 2 节层次在 Windows 上以真实文件系统/命名管道/进程运行（`simulation.test.js` 仍使用注入适配器模拟 ACL/进程，`static.test.js` 仍为静态检查）。

## 5. 实际结果（本机 macOS 宿主）

2026-12-17 在 macOS 26.7.3 arm64、Node v24.24.0、分支 `t02-macos-windows` 执行 `bash 验证/OS-06-windows/verify-macos.sh`，退出码 0。详细摘要、TAP 与清单证据见 `验证/OS-06-windows/results-macos-2026-12-17.txt` 及同目录最新 `run.*/`。

| 套件/检查 | 预期 | 实际 |
| --- | --- | --- |
| `resilience` | tests 18 / pass 16 / skipped 2 / fail 0 | 符合；2 项原生 Windows 用例显式跳过，不计通过 |
| `common` | 6 / 6 / 0 / 0 | 符合 |
| `windows-contract` | 13 / 11 / 2 / 0 | 符合；2 项原生 Windows 跳过 |
| `windows-clients-installation` | 19 / 12 / 7 / 0 | 符合；7 项原生 Windows 跳过 |
| `node --check`、`bash -n`、`verify.ps1` 纯 ASCII | 通过 | 通过 |
| `manifest.sha256` | 全部匹配 | 通过（14 个交付文件） |
| 临时目录清理 | 无新增残留 | `newLeftovers=0` |

**原生 Windows 待实测**：本机无法执行 `verify.ps1` 及 `native.test.js`，只完成脚本静态一致性与纯 ASCII 检查，未宣称真机通过。

### 5.1 复核整改记录（r2）

独立复核指出 `native.test.js` 的 PowerShell 源码入口用例把项目目录路径当作项目 ID 传给 `task`/`wait`/`read`/`restart`/`receipt`，而 CLI 只按 `open` 返回的生成 `projectId` 查找已打开项目，原生执行时必然返回 `NO_PROJECT`。已修正：

- `open` 仍接收项目目录路径（`SKYLORE_TEST_PROJECT`）；
- 取得 `opened.projectId` 后写入测试环境 `SKYLORE_TEST_PROJECT_ID`，后续全部项目命令改用该 ID；
- 更新 `manifest.sha256` 并重跑 `bash 验证/OS-06-windows/verify-macos.sh`，结果见 `验证/OS-06-windows/results-macos-2026-12-17-r2.txt` 与新的 `run.*` 证据目录；首轮 `results-macos-2026-12-17.txt` 与 `run.fi0SWY/` 保留。

该修正只影响原生 Windows 跳过用例的参数来源；本机 macOS 复验仍为 16 项通过、2 项原生跳过、0 失败，映射到共享运行路径的 `wait` 等逻辑已由 `recovery.test.js` 在本机验证。原生 Windows 仍如实标注待实测。

## 6. 未覆盖与待办

- 原生 Windows 真实 NTFS ACL、命名管道、`Win32_Process` 创建时间与进程树回收、PowerShell 5.1 源码入口实际执行：**待实测**，入口与断言已交付。
- 真实客户端登录线路、真实模型调用、真实工具权限或外部网络：**未覆盖**；全部使用离线 fixture 与合成传输，未授予真实工具权限。
- 非 NTFS/ReFS、域账户/漫游配置、超过 260 字符路径、安全软件拦截、长时压测：**未覆盖**。
- 现役 Core、T01 的 `api/`、会话、成员、调度、安装与运行实例：**未触碰**；本机未重跑真实 Dock/安装覆盖。
- OS-04、Linux、WSL、跨机协同、新增托盘：**延期/不涉及**。
- 新增测试文件登记到 `core/tools/test/platform.tsv` 与 OS-07 Windows 一键入口：**待 OS-07 步骤**（不在本步写入范围）。

## 7. 回退与边界

- 本步无生产代码改动、无数据迁移、无安装或发布。回退仅删除 `core/test/platform/windows/resilience/`、`docs/platform/OS-06-windows.md`、`验证/OS-06-windows/`，不影响公共平台接口、Windows 运行时/接线、macOS 后端或其它任务成果。
- 若测试失败需要排查，先保留现场和证据目录；按结果中的临时 `--home`、实例号与 PID 核对并只回收自己启动的进程，不清理无关实例、不删除有效锁。
- 沿用原生客户端与用户既有连接权限和审批，不新增 Agent 工具、文件、联网、会话、通信或职责限制。
