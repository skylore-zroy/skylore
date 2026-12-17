# OS-06 Windows 专项验证入口

依据 `platform-delivery/skills/skylore-platform/SKILL.md` 与 `platform-delivery/skills/skylore-platform/references/T02.md`。说明与验收对照见 [docs/platform/OS-06-windows.md](../../docs/platform/OS-06-windows.md)。

## macOS 宿主（模拟与跨主机共享路径）

在 `platform-core/` 执行：

```bash
bash 验证/OS-06-windows/verify-macos.sh
```

生成 `验证/OS-06-windows/run.*/`，校验语法、`verify.ps1` 纯 ASCII、14 个交付文件的 `manifest.sha256`，并运行：

| 套件 | tests | pass | skipped | 说明 |
| --- | ---: | ---: | ---: | --- |
| `resilience` | 18 | 16 | 2 | 2 项为原生 Windows 专用，macOS 跳过，不计通过 |
| `common` | 6 | 6 | 0 | OS-06 公共回归 |
| `windows-contract` | 13 | 11 | 2 | OS-03-wire 回归 |
| `windows-clients-installation` | 19 | 12 | 7 | OS-05 回归 |

预期退出码 0，输出 `PASS: OS-06 Windows host simulation and regression checks` 与 `newLeftovers=0`。实际本轮结果见 `results-macos-2026-12-17.txt`（首轮）与 `results-macos-2026-12-17-r2.txt`（复核整改后复验）。本机无原生 Windows，模拟与宿主路径结果不代表真机通过。

## 原生 Windows（待实测）

在原生 Windows 10/11、Node ≥24、系统自带 Windows PowerShell 5.1 的 `platform-core` 根目录执行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\验证\OS-06-windows\verify.ps1
```

预期检查点：

1. `CHECKPOINT 1/5`：确认原生 Windows、Node/PowerShell 版本与交付文件；
2. `CHECKPOINT 2/5`：7 个测试文件、18 个必测名；
3. `CHECKPOINT 3/5`：运行全部 18 项，TAP `tests=18 pass=18 fail=0 skipped=0 cancelled=0 todo=0`；
4. `CHECKPOINT 4/5`：新增 `skylore-os06w-*` 临时目录清理为 0；
5. `CHECKPOINT 5/5 PASS ... requiredTests=18 on native Windows`，退出码 0。

非 Windows 主机退出码 2；缺文件、缺摘要、计数不符、跳过、失败、必测名缺失或临时目录残留均非零退出并打印 `FAIL:`。

## 测试文件与覆盖

- `core/test/platform/windows/resilience/simulation.test.js`（2 项）：注入模拟适配器的 Windows 控制器并发单实例、独立 home 并行、锁冲突、命名管道断线/部分帧/认证拒绝与清理。
- `files.test.js`（1 项）：中文空格路径下真实硬链接、目录链接（win32 为 junction）、大小写别名跨项目互斥与索引重载。
- `transport.test.js`（2 项）：写帧后断开仅凭回执恢复、残帧不触发 dispatch；两项目同命令号/任务/回执/会话/重启隔离。
- `recovery.test.js`（6 项）：worker 在 `accepted`/`claimed`/`received`/`work-committed` 崩溃后两次重启的身份保留、未知不重投、成果续用；ACP 提前退出保留未决尝试；控制器死亡回收进程树并保留待核实状态。
- `cooperation.test.js`（3 项）：同一文件冲突与无关并行写入、会话权限继承/原线程/工具与逐次审批无新增限制、审核退回复用已完成成果且独立步骤不重跑。
- `native.test.js`（2 项，仅 win32 运行）：真实用户态后台单实例/ACL/命名管道认证/锁冲突/无关进程保护；PowerShell 源码入口隔离完整任务生命周期、重启成果保持与干净退出。该文件在 `open` 后使用返回的 `projectId`（经 `SKYLORE_TEST_PROJECT_ID` 传入）执行后续 `task`/`wait`/`read`/`restart`/`receipt`，仅 `open` 接收项目目录路径。
- `static.test.js`（2 项）：`verify.ps1` ASCII 与必测清单/数量同磁盘测试一致；交付清单哈希匹配。

辅助文件：`support.cjs`（隔离环境、临时目录、原始帧与断言辅助）、`probe.cjs`（仅本例离线 fixture worker 的一次性故障屏障）、`stubborn-child.cjs`（60 秒无响应 ACP 子进程替身，仅由真实进程树回收提前结束）。

所有用例只使用 `platform-core/` 副本、临时目录、独立 `--home` 与 `--fixture`；不触碰现役 Core、T01、安装实例或真实模型。原生 Windows 实测、非 NTFS/域账户/超长路径与真实客户端登录线路仍未覆盖。
