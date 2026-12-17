# OS-07 Windows 一键验证入口

依据 `platform-delivery/skills/skylore-platform/SKILL.md` 与 `platform-delivery/skills/skylore-platform/references/T02.md`。完整说明、覆盖对照、退出码和边界见 [docs/platform/OS-07-windows.md](../../docs/platform/OS-07-windows.md)。

## 原生 Windows（待实测）

在原生 Windows 10/11、Node ≥24、系统自带 Windows PowerShell 5.1 的 `platform-core` 根目录执行一条命令：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\verify-windows.ps1
```

可选参数 `-EvidenceDir <目录>` 指定脱敏证据目录；默认在 `验证\OS-07-windows\run.<随机>`。

预期检查点（非 Windows 主机退出码 2，不把模拟当实测）：

1. `CHECKPOINT 1/6`：原生 Windows、Node ≥24、系统 Windows PowerShell 5.1 与版本信息；
2. `CHECKPOINT 2/6`：纯 ASCII、JS 语法、交付清单哈希、必需文件与 7+3 个测试文件清单；
3. `CHECKPOINT 3/6`：`node tools/test/run.cjs windows` 公共/模拟/原生登记目录（当前 `common=75/75`、`windows-sim=92/92`、`native-windows=14/14`，合计 181/181，issues=0）；
4. `CHECKPOINT 4/6`：OS-06 resilience 18/18（原生 Windows 跳过数必须为 0）；
5. `CHECKPOINT 5/6`：OS-07 regression 5/5，含临时安装根、独立 `--home`/`--fixture` 的完整业务链；
6. `CHECKPOINT 6/6`：临时目录无新增残留、分类统计与 `summary.json` 落盘，打印 `PASS ... on native Windows`，退出码 0。

任何失败打印 `FAIL: CHECKPOINT x/6 <定位信息>` 并以文档列出的非零退出码结束，证据保留在 `验证\OS-07-windows\run.*\`。

## macOS 宿主（本机可复跑，原生 Windows 跳过）

在 `platform-core/` 执行：

```bash
bash 验证/OS-07-windows/verify-macos.sh
```

脚本校验回归文件语法、`verify-windows.ps1` 纯 ASCII 与 `manifest.sha256`，再运行静态/模拟/共享路径套件：

| 套件 | tests | pass | skipped | 说明 |
| --- | ---: | ---: | ---: | --- |
| `resilience` | 18 | 16 | 2 | OS-06；2 项原生 Windows 跳过，不计通过 |
| `regression` | 5 | 4 | 1 | OS-07；3 项静态 + 1 项共享路径链通过，1 项原生完整链跳过 |
| `common` | 6 | 6 | 0 | 共享公共回归 |
| `windows-contract` | 13 | 11 | 2 | OS-03-wire 回归 |
| `windows-clients-installation` | 19 | 12 | 7 | OS-05 客户端与安装回归 |
| `windows-runtime` | 71 | 66 | 5 | OS-03 Windows 运行时回归 |

预期退出码 0，输出 `PASS: OS-07 Windows host static, simulated, regression and portable chain checks`，并标明原生 Windows 未在该宿主运行、跳过项不计通过。复核补差后的复跑（2026-12-17，macOS arm64 / Node v24.24.0）仍全部符合上表：132 项中 115 通过、17 项原生 Windows 跳过、0 失败、`newLeftovers=0`，证据见同目录 `results-macos-2026-12-17-r2.txt` 和对应 `run.*/`；首轮 `results-macos-2026-12-17.txt` 与 `run.LTYPNx/` 保留。

工程师目录只读核对的复核与影响记录（2026-12-17）：统一入口 `win32` 仍选中 181 项（`common=75`、`windows-sim=92`、`windows=14`）；resilience 18 + regression 5 共 23 项、10 个测试文件未登记 `platform.tsv`，其中 3 项仅限原生 Windows、8 项与既有用例同名（历史对照须按文件+用例名匹配）。当前未登记，故 181+18+5=204 不重复计数；若后续登记 23 项而入口仍直接执行两个套件，总 `tests` 会变为 227 并重复计入 23 项，登记时须同步调整去重口径。本次仅补充记录并更新文档/清单哈希，未改 `platform.tsv`、`verify-windows.ps1` 或测试逻辑；原生 Windows 仍待实测，跳过不计通过。复验见同目录 `results-macos-2026-12-17-r3.txt` 与最新 `run.*/`。

复核退回的关联依赖已在本轮修正并复验：OS-05 的 `clients/install.test.js`、`installation/native.test.js` 后续项目命令改用 `open` 返回的 `projectId`（`验证/OS-05-windows/results-macos-2026-12-17-r3.txt`）；OS-03 的 `runtime/native.test.js` 命名管道错误实例用例改为客户端断言 `BAD_REPLY`，并以裸帧核对服务端 `STALE_INSTANCE`/`committed:false` 且未派工（`验证/OS-03/results-macos-2026-12-17-remediation3.txt`）。`verify-windows.ps1` 未改，仍以 `node tools/test/run.cjs windows` 选中 181 项（common=75、windows-sim=92、windows=14）并直接运行 resilience 18 项与 regression 5 项。原生 Windows 的实际执行、安装/卸载、命名管道、ACL 与完整业务链仍为**原生 Windows 待实测**，跳过与未运行项不计为通过。
