# OS-03-wire 验证说明

任务依据：`platform-delivery/skills/skylore-platform/SKILL.md` 与 `platform-delivery/skylore-platform/references/T02.md`（位于团队根目录的 `platform-delivery/skills/skylore-platform/`）。实现与接口核对见 [docs/platform/OS-03-wire.md](../../docs/platform/OS-03-wire.md)。

本步交付 Windows 平台接线（`core/src/platform/windows/index.js` 与 `core/src/platform/windows/adapter/`）、契约测试（`core/test/platform/windows/contract/`）和全部复验脚本。当前主机为 macOS，**原生 Windows 待实测**；本目录分别记录模拟验证、静态检查和待实测项。

## 1. macOS 宿主：模拟复跑

在 `platform-core` 根目录执行：

```bash
bash 验证/OS-03-wire/verify-macos.sh
```

脚本先对所有新增/修改的 JS 做 `node --check`，再以 `--test-reporter=tap` 运行 4 组测试，并将 TAP 与 stderr 保存到新建的 `验证/OS-03-wire/run.XXXXXX/`，最后输出每组 TAP 计数；任一失败返回非零。

本次实际执行（2026-12-17，macOS 26.7.3 arm64，Node v24.24.0）：证据目录 `验证/OS-03-wire/run.D0wdn5/`（`contract.tap`、`runtime.tap`、`platform-contract.tap`、`clients.tap` 及对应 `.err`）。此为退回修正后的复跑；修正前证据保留在 `run.Muse3f/`。

| 套件 | tests | pass | fail | skipped | 说明 |
| --- | ---: | ---: | ---: | ---: | --- |
| 本步接线契约 `contract/*.test.js` | 13 | 11 | 0 | 2 | 2 项原生 Windows 条件测试在 macOS 跳过，不计通过 |
| OS-03 运行时 `runtime/*.test.js` | 71 | 66 | 0 | 5 | 保留已通过模块，确认未回归 |
| OS-01 公共契约 `contract/*.test.js` | 10 | 10 | 0 | 0 | 选择器/读取/协议兼容 |
| OS-05 Windows 客户端 `clients/*.test.js` | 11 | 6 | 0 | 5 | 入口与客户端模拟回归 |

也可以单独运行接线测试：

```bash
node --test --test-concurrency=1 core/test/platform/windows/contract/*.test.js
```

预期（macOS 宿主）：`tests 13 / pass 11 / fail 0 / skipped 2`，退出码 0。

### 模拟验证覆盖与边界

- **真实执行的部分**：临时目录与文件的创建/读写/清理、真实 Node 子进程退出清理夹具、真实本机 socket 上的 4 字节帧、分片/连接/断开/错误映射、通过 `contract.connect` 检查完整回执对象、`process.platform` 在子进程中被覆盖为 `win32` 时公共选择器的实际加载分支、`node --check` 语法检查。
- **模拟的部分**：Windows DACL（显式 ACL 记录，不依赖 POSIX uid/mode）、`Win32_Process` 进程表、PowerShell 调用；命名管道在 POSIX 宿主映射到临时目录下的 Unix socket，在原生 Windows 上测试改用真实命名管道。
- **不构成真机结论**：macOS 上 2 项原生测试标记为 skipped，未计入通过。

## 2. 原生 Windows：一键复验（待实测）

在原生 Windows 10/11（Node ≥24，系统自带 Windows PowerShell 5.1）的 `platform-core` 根目录执行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\验证\OS-03-wire\verify.ps1
```

脚本会：

1. 拒绝非原生 Windows 主机（打印 `NOT RUN` 并以退出码 2 结束，不把模拟当实测）；检查 Node ≥24、PowerShell 5.1、4 个测试文件、`support.cjs`、退出夹具、适配层源码与本文件/文档存在；
2. 以 `--test-reporter=tap` 运行 `entry/lifecycle/errors/native` 共 13 项；
3. 解析 TAP 摘要并要求 `tests=13, pass=13, fail=0, cancelled=0, skipped=0, todo=0`，同时逐项核对 13 个必测测试名全部为通过（不是跳过/失败）；
4. 任一项不满足打印 `FAIL:` 并返回非零；全部通过打印 `CHECKPOINT 4/4 PASS: ... on native Windows` 并返回 0。

预期检查点：本步 13 项中 11 项模拟/逻辑测试在原生 Windows 上同样以真实文件/命名管道执行，加上 2 项原生测试（真实系统适配器的控制器生命周期与身份检查；共享 CLI `start`→`status`→`rpc hello`→`rpc status.read`→`quit` 经公共选择器启动、通信并退出）。共享 CLI 的 `start` 内部等待窗口为 27 秒（基线 `core/l0/cli.mjs`，本步未改），慢机的原生实测需留意；测试侧 `runCli` 超时 120s、退出等待 30s。

原生 Windows 同时建议执行既有入口（本步未改其模块）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\验证\OS-03\verify.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\验证\OS-05-windows\verify.ps1
```

## 3. 验收对照与状态

| 验收要求 | 证据（模拟） | 原生 Windows |
| --- | --- | --- |
| 与 OS-01 契约一致、入口平铺导出、无 this 依赖 | `contract.tap` 前 4 项 | `native.test.js` + 同套件在 win32 全量执行 |
| 公共选择器定位实现/回退 | `contract.tap` 第 3 项（子进程覆盖 `process.platform`） | 同一测试在 win32 执行 |
| 启动、请求、回执、状态、退出可复现 | `lifecycle.test.js` 控制器全链路 + 退出夹具；`entry.test.js` launch 参数/环境 | `native.test.js` 两项 + `verify.ps1` |
| 错误路径不误删有效锁 | `errors.test.js` 损坏锁保留/停止报告失败；`lifecycle.test.js` 竞争 `LOCKED` 字节不变 | `verify.ps1` 内对应测试在真实 ACL/管道上执行 |
| 不误杀无关进程 | `lifecycle.test.js` 只回收已跟踪树、无关 PID 存活；未跟踪拒绝 | 底层由 OS-03 运行时原生测试另覆盖 |
| 不降级身份检查 | `errors.test.js` 错误 secret/实例/畸形请求/篡改端点/死或复用控制器/查询失败均在 dispatch/连接前拒绝；错误实例号客户端判 `BAD_REPLY`，裸帧核对服务端 `STALE_INSTANCE`/`committed:false`/无 dispatch | `native.test.js` 真实命名管道上重复错误 secret/实例检查，并以裸帧核对服务端 `STALE_INSTANCE`/`committed:false`/`requestId`/`instanceId` |
| 分列模拟与真机证据 | 本目录 `run.D0wdn5/`（修正前 `run.Muse3f/` 保留）与 `results-macos-2026-12-17.txt` | **待实测**（无 Windows 主机）；脚本与断言已就绪 |

## 4. 未覆盖与剩余风险

- 原生 Windows 上的 Windows PowerShell 5.1 脚本执行、真实 ACL、命名管道默认 DACL、`Win32_Process`/CIM 查询、共享 CLI/daemon 启动与退出：**待实测**。
- 共享 `common/files.readJSON` 与 `l0/state-files.readChecked` 在 Windows 上依赖 `O_NOFOLLOW`/`O_NONBLOCK` 与 `fstat` 字段比较；原生 CLI 测试会间接覆盖，仍需真机确认。
- 共享 `daemon.js` 的 `req.auth === secret` 为基线写法；OS-03 `pipe.authorize` 与接线控制器使用 `timingSafeEqual`。已交工程师参考，本步未改共享文件。
- 域账户/漫游配置/非 NTFS（FAT/exFAT）/超长路径/安全软件拦截 PowerShell 或 CIM：未覆盖，失败时按稳定错误码闭合。

## 5. 文件

- `verify-macos.sh`：macOS 宿主模拟复跑与证据保存脚本。
- `verify.ps1`：原生 Windows 一键验证（纯 ASCII，Windows PowerShell 5.1 可读）。
- `results-macos-2026-12-17.txt`：本次 macOS 实际执行记录。
- `manifest.sha256`：本步交付源码、测试、文档与脚本的 SHA-256 清单。
- `run.D0wdn5/`：本次（退回修正后）TAP 证据目录；`run.Muse3f/`：修正前证据目录（保留）。
