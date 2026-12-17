# OS-03 验证入口与检查点

本目录对应 T02 的 OS-03（原生 Windows 独立运行时模块）。详细语义依据、接口约定和回退办法见 `platform-core/docs/platform/OS-03.md`。

## 1. 本机（macOS）静态 + 模拟验证

```bash
cd platform-core
node --test --test-concurrency=1 core/test/platform/windows/runtime/*.test.js
```

预期检查点：

- `tests 71`、`pass 66`、`fail 0`、`skipped 5`（跳过的是 `native.test.js` 的 5 项原生 Windows 测试）；
- 真实临时目录/文件 I/O 覆盖中文与空格路径、锁竞争（4 个真实 OS 进程屏障同时竞争恰有 1 个成功）、陈旧锁/PID 复用/失败闭合、孤儿保留、ACL 校验拒绝分支、帧边界与鉴权、后台超时只回收已验证树等；
- 陈旧锁并发接管：两个真实 OS 进程同时接管同一陈旧锁（夹具按 `argv[7]` 读取陈旧 PID，原持有者已退出/gone）时恰有 1 个成功、另一个 `LOCKED`，winner 发布的新锁在其存活期间与磁盘记录一致且未被移入 orphan；另覆盖死接管者留下的 `reap` 认领代次可由下一代接管，损坏认领文件失败闭合；
- OS-01 接线模拟断言：controller.lock 写入传入实例编号与 CreationDate、`verifyController`/端点校验（死控制器 `OFFLINE`、身份不符 `UNSAFE_ENDPOINT`、查询失败 `LOCK_UNCONFIRMED`，失败前不建连也不发 secret）、`launch` 严格透传传入 env（不合并 `process.env`、不隐式注入变量）、`trackChild` 首次记录创建时间后 `terminate` 回收所持树且失败抛错；
- 本轮补差回归：模拟 ACL 不依赖 `process.getuid()`/POSIX mode bits（显式移除 `getuid` 仍可通过；宽松文件/目录用可移植模拟 ACL 标记；symlink 在 Windows 无权限时用 junction 或标记 reparse 回退）；进程树后代缺 CreationDate 时失败闭合且不杀任何进程、杀根前确认快照新增后代被回收、根消失后核实剩余后代；损坏/非法 CreationDate 锁证据与 reap 认领失败闭合且保留原锁；并发陈旧锁夹具按 `argv[7]` 读取陈旧 PID 并断言原持有者已退出（`staleOwnerGone=true`）；
- ACL、`Win32_Process`、真实命名管道、PowerShell 解释器执行属于注入模拟或原生条件测试，**在 macOS 上不计为真机结论**；
- 实际结果记录：`results-macos-2026-12-17.txt`（首轮）、`results-macos-2026-12-17-wiring.txt`（OS-01 接线复跑）、`results-macos-2026-12-17-remediation.txt`（上一轮增量复验）、`results-macos-2026-12-17-remediation2.txt`（本次全量复验：71 项中 66 通过、0 失败、5 原生跳过）。

只跑某个模块，例如：

```bash
node --test --test-concurrency=1 core/test/platform/windows/runtime/lock.test.js
node --test --test-concurrency=1 core/test/platform/windows/runtime/process.test.js
node --test --test-concurrency=1 core/test/platform/windows/runtime/pipe.test.js
node --test --test-concurrency=1 core/test/platform/windows/runtime/security.test.js
node --test --test-concurrency=1 core/test/platform/windows/runtime/background.test.js
node --test --test-concurrency=1 core/test/platform/windows/runtime/paths.test.js
node --test --test-concurrency=1 core/test/platform/windows/runtime/scripts.test.js
node --test --test-concurrency=1 core/test/platform/windows/runtime/contract.test.js
```

## 2. 原生 Windows 一键验证（待实测）

要求：原生 Windows 10/11、Node ≥24、系统自带 Windows PowerShell 5.1，无需管理员权限，不使用 WSL。

```powershell
cd platform-core
powershell -NoProfile -ExecutionPolicy Bypass -File .\验证\OS-03\verify.ps1
```

等价直接运行（PowerShell 中显式传文件列表）：

```powershell
$files = Get-ChildItem .\core\test\platform\windows\runtime -Filter *.test.js | Sort-Object Name | ForEach-Object FullName
node --test --test-concurrency=1 @files
```

预期输出检查点：

1. `CHECKPOINT 1/4 native Windows confirmed (OS=Windows_NT)`；在非 Windows 上脚本以退出码 2 拒绝运行，不把模拟当实测。
2. `CHECKPOINT 2/4 node=<版本> powershell=<版本> testFiles=9 requiredTests=15`。
3. `CHECKPOINT 3/4 running OS-03 static/simulated + native Windows tests (TAP)...`
4. 脚本解析 TAP 摘要并打印 `TAP parsed counts: tests=71 pass=71 fail=0 skipped=0 cancelled=0 todo=0`（`native.test.js` 的 5 项原生测试实际执行并通过）。
5. 脚本同时逐项核对 9 个必测测试文件与 15 个必测测试名；缺文件、缺测试、跳过、失败、取消、todo 或 TAP 摘要缺失都会以非零退出码打印 `FAIL:`，不得报告全部通过。检查点 4 的实际通过文本为 `CHECKPOINT 4/4 PASS: tests=71 pass=71 fail=0 skipped=0 cancelled=0 todo=0 requiredTests=15 on native Windows`，退出码 0。

原生测试覆盖（仅在 `process.platform === 'win32'` 执行）：

| 断言点 | 说明 |
| --- | --- |
| 真实 ACL | 中文+空格临时目录 `privateDir` 实际加固并 `Get-Acl` 回读校验；`runtime.json` 私有 ACL 与读写往返 |
| 真实锁 | 子进程持锁时父进程 `LOCKED` 且内容不变；强杀子进程后按 CreationDate 核实陈旧、保留 `.orphan-*` 并接管；两个真实竞争者并发接管同一陈旧锁恰有 1 个成功、另一个 `LOCKED`，winner 的新锁不被移走；`exclusively` 写入匹配的实例编号与进程 CreationDate |
| 真实命名管道 | 正确 secret 中文 payload 往返；错 secret `NOT_AUTHORIZED`、非法 payload `INVALID_PAYLOAD`；错 instanceId 由客户端判 `BAD_REPLY`，裸帧核对服务端 `STALE_INSTANCE`/`committed:false`/回显 `requestId` 与服务端 `instanceId` 且未触发派工；8 路并发；关闭后连接失败 |
| 真实进程树 | `startBackground` 分离启动根+孙进程；`stop()` 回收整棵树；无关进程存活且 CreationDate 不变；就绪超时只回收已验证树 |
| OS-01 契约适配 | 真实 ACL 保护文件/checkedFile、独占锁、管道 listen/connect/validateEndpoint（核对锁与实例/PID，释放后 OFFLINE）、isGone、trackChild 首次记录后 terminate 回收所持子进程树 |

## 3. 结果记录与未覆盖项

- 已执行（macOS 宿主，Node v24.24.0，无 PowerShell）：首轮见 `results-macos-2026-12-17.txt`，OS-01 接线复跑见 `results-macos-2026-12-17-wiring.txt`（65 项：60 通过、0 失败、5 原生跳过），上一轮整改增量见 `results-macos-2026-12-17-remediation.txt`，上一轮全量复验见 `results-macos-2026-12-17-remediation2.txt`，本次复核补差复验见 `results-macos-2026-12-17-remediation3.txt`（71 项：66 通过、0 失败、5 原生跳过）。本轮补差仅修正 `runtime/native.test.js` 的命名管道错误实例断言：客户端 `BAD_REPLY` + 裸帧服务端 `STALE_INSTANCE`/`committed:false`/未派工；测试名称、数量与 `verify.ps1` 未变，生产实现未改。
- 原生 Windows：**待实测**（本次交付环境无 Windows 主机；`native.test.js` 的 5 项在 macOS 上显示为 skipped；`verify.ps1` 仅完成静态 ASCII、15 个必测名与计数一致性检查，未在 PowerShell 5.1 中执行）。
- 未覆盖/已知限制：Node 命名管道默认 DACL 允许 SYSTEM/Administrators/创建者所有者完全控制、Everyone/匿名读取（身份边界是 ACL 保护的 256 位 secret + 每请求鉴权）；域账户/漫游配置/非 NTFS/超长路径（>260）/安全软件拦截 CIM 或 PowerShell 未实测；OS-04、Linux、WSL、跨机协同、新增托盘按 T02 延期。
- 本验证只使用临时目录与隔离副本，不覆盖安装、不操作现役 Core/T01、不推送发布。
