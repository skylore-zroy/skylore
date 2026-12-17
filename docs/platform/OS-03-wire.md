# OS-03-wire · Windows 平台接线

任务依据：`platform-delivery/skills/skylore-platform/SKILL.md` 与 `platform-delivery/skills/skylore-platform/references/T02.md`。工作区为 `platform-core/`，位于 `t02-macos-windows` 分支；本步在 [OS-01](OS-01.md) 公共运行时接口、[OS-03](OS-03.md) Windows 运行时模块和 [OS-05-windows](OS-05-windows.md) 客户端入口之上完成 Windows 平台接线、适配层和契约测试。公共文件（`core/src/platform/index.js`、`core/src/l0/*`、`core/src/l2/*`、`core/src/v2/*`、`core/l0/cli.mjs`）由工程师统一集成，本步未改。

## 1. 交付范围与文件

本步只在以下位置写入：

| 路径 | 内容 |
| --- | --- |
| `core/src/platform/windows/index.js` | 公共选择器在 win32 加载的平铺入口，转出 `windows/adapter` 构造的默认平台对象 |
| `core/src/platform/windows/adapter/index.js` | `createWindowsAdapter` / `createWindowsPlatform` / 默认 `platform`；组合 OS-01 契约、OS-03 运行时辅助与 OS-05 客户端方法 |
| `core/src/platform/windows/adapter/controller.js` | 控制器生命周期接线：文件安全、单实例锁、命名管道监听、私有端点、认证请求、回执/状态、退出与清理 |
| `core/src/platform/windows/adapter/client.js` | `readEndpoint` / `request`：发送凭据前按公共记录字段与控制器锁/进程身份校验，再走命名管道帧 |
| `core/src/platform/windows/adapter/record.js` | 公共 `runtime.json` 记录字段校验（`socket`、UUID 实例号、64 位 hex secret、PID、fixture/dock） |
| `core/test/platform/windows/contract/` | 契约接线测试：入口/选择器、生命周期、错误路径与身份检查、原生 Windows 条件测试、退出夹具 |
| `docs/platform/OS-03-wire.md` | 本文件 |
| `验证/OS-03-wire/` | macOS 宿主复跑脚本与证据、原生 Windows PowerShell 一键复验脚本、结果记录与清单 |

保留并继续使用已通过的 OS-03 运行时模块（`core/src/platform/windows/runtime/`）、OS-05 客户端模块（`core/src/platform/windows/clients.js`）及其中测试，未修改它们。未改 `api/`、现役 Core、T01、安装入口或任何运行实例；未覆盖安装、未发布、未推送。

## 2. 接线结构与接口核对

### 2.1 公共选择器与平铺入口

公共选择器 `core/src/platform/index.js` 在 `process.platform === 'win32'` 时优先加载 `core/src/platform/windows/index.js`，缺失时才回退到 `windows/runtime/contract.js` 的 `contract` 导出；配置和项目数据不能选择实现。`windows/index.js` 现在只做一件事：转出 `require('./adapter').platform`。`adapter/index.js` 用 `createContract({adapter, spawnImpl, netImpl, env, cwd})` 构造 OS-01 契约，用 `createWindowsClients` 构造 OS-05 客户端方法，然后：

- 先铺开 OS-03 运行时模块的实现标记、错误码、模块与辅助导出（`implementation`、`errors`、`paths`、`scripts`、`powershell`、`adapters`、`security`、`lock`、`pipe`、`background`、`process`、`contract` 等），保持 OS-05 文档所述平铺形态；
- 再用 OS-01 的 14 个契约方法覆盖同名 drop-in：`defaultHome`、`privateDir`、`ownedDirectory`、`checkedFile`、`protectFile`、`syncDir`、`exclusively`、`launch`、`listen`、`validateEndpoint`、`connect`、`isGone`、`trackChild`、`terminate`；
- 最后挂上 `findCLI`、`executable`、`spawnClient`。

所有函数都是闭包，可脱离 `this` 解构调用；加载入口不做任何原生 I/O（不调用 PowerShell、不查询进程、不创建文件）。`_contract` / `_adapter` 是非枚举属性，供接线测试与适配层使用，不进入公共选择器包装后的可枚举面。注意 `entry.contract` 是从 OS-03 运行时平铺继承的默认适配器契约（保留 drop-in 兼容面）；注入模拟适配器或自定义 `netImpl` 的调用方/测试应使用 `createWindowsAdapter` 返回的 `contract`（即 `entry._contract`），不要混用 `entry.contract`。平台层不反向加载 `l0/local.js`、`Store`、`Host` 或 `connect.js`，由测试扫描源码确保。

### 2.2 控制器生命周期（`adapter/controller.js`）

`createController({home, instanceId, secret, fixture, dock, adapter, contract, dispatch, installExitCleanup})` 把 OS-01 契约按共享 daemon 的顺序接起来：

1. **文件安全**：`contract.privateDir(home, true)` 创建/校验私有目录；端点写入用 OS-03 `security.writeJSON`（同目录临时文件、加固 ACL、fsync、原子重命名），读取/校验用同一 ACL 规则与 `checkedFile` 语义。
2. **单实例锁**：`contract.exclusively(controller.lock, {home, instanceId})` 把 home、实例编号和当前进程 `CreationDate` 写入锁记录；竞争抛 `LOCKED` 且不触碰原锁和端点；成功取得控制器锁后清除上一控制器遗留的 `runtime.json`（由 `contract.exclusively` 完成）。
3. **命名管道**：`contract.listen(home, instanceId, onClient)` 校验私有 home 后按当前用户 SID 与 home 计算管道名并监听；返回 `{socket, close()}`。端点记录按公共层形状写入 `runtime.json`：`{instanceId, socket, secret, pid, fixture, dock}`，写入后再经 `contract.validateEndpoint` 自检命名管道、控制器锁、实例编号、PID 与创建时间。
4. **认证请求与回执**：每个连接用 OS-03 `pipe.receive` 读取与共享层相同的 4 字节大端长度帧（1 MiB 上限、严格 UTF-8），先经 `pipe.authorize(req, secret, instanceId)` 校验 256 位 secret（`timingSafeEqual`）、实例编号与 payload 形状；失败只回错误帧，不调用 `dispatch`、不产生副作用。成功回执为 `{v:1, type:'receipt', ok:true, requestId, instanceId, data}`，错误为 `{v:1, type:'error', ok:false, error, committed, requestId, instanceId}`。
5. **状态与退出**：内置 `hello`、`status.read`、`runtime.quit`；`runtime.quit` 返回 `{operationId, quitGeneration}` 后异步执行 `stop()`。`stop()` 关闭监听、结束连接、仅当 `runtime.json` 仍等于本控制器记录时才删除、仅当锁内容仍等于自己的记录时才释放（否则报告 `lockReleased:false`、`released:false` 并保留原锁）、写 `last-stop.json`（仅 `released` 为真且 `unconfirmed:[]` 才表示干净释放）。`installExitCleanup:true` 时在进程 `exit` 事件执行同样的自有端点/锁清理（`release.quiet()`），不删除他人文件。`stop()` 幂等。

共享 daemon 仍持有自己的 Supervisor 与 `handle()`；本模块只负责端点、锁和退出路径，不改变 daemon 的业务/会话/权限语义。

### 2.3 端点读取与请求（`adapter/client.js`）

`readEndpoint(home, {adapter, contract, fixture})` 镜像共享 `local.endpoint` 的顺序：`contract.privateDir(home,false)`（home 不存在映射 `OFFLINE`）→ 私有 `security.readJSON(runtime.json)`（缺失 `OFFLINE`、损坏 `CORRUPT_RUNTIME_FILE`、ACL/链接异常 `UNSAFE_RUNTIME_FILE`）→ 校验字段（`socket` 非空、UUID 实例号、64 位 hex secret、PID 范围、`fixture`/`dock` 布尔）→ `contract.validateEndpoint` 重算管道名并核对 `controller.lock` 的 home/实例/PID/`CreationDate`（死/复用控制器 `OFFLINE`，字段不符 `UNSAFE_ENDPOINT`，查询失败 `LOCK_UNCONFIRMED`，均不建立连接、不发送 secret）。`fixture` 参数存在时检查模式一致（`MODE_MISMATCH`）。

`request(home, spec, {...})` 在 `readEndpoint` 成功后调用 OS-03 `pipe.sendRequest`，使用同一 4 字节帧、`DELIVERY_UNKNOWN`/`BAD_REPLY`/`OFFLINE` 等错误语义；`request` 为 async，校验失败表现为可等待的 rejected Promise。

### 2.4 与工程师共享接口的核对结果

| 接口 | 核对结果 |
| --- | --- |
| 选择器加载 | `core/src/platform/index.js` 在 win32 优先加载 `windows/index.js`；入口平铺 14 个契约方法 + 3 个客户端方法。未发现需要改共享选择器的差异；缺失入口时回退 `runtime/contract.js` 的路径保留并有测试。 |
| `launch` | 直接使用传入 `env`（不合并 `process.env`、不补写变量、会话标识保持被遮蔽）；参数为 `process.execPath` + `src/l0/daemon.js`，fixture 追加 `--fixture`，`cwd=root`、`detached:true`、`stdio:'ignore'`、`windowsHide:true`、`shell:false`，不 unref（由公共层处理）。Windows 无 Dock，`headless` 不影响启动参数。 |
| `exclusively` | daemon 传 `{home, instanceId}`；`launch.lock` / `worker.lock` 调用不传选项时默认 `home=dirname(file)`、随机实例号、当前进程 `CreationDate`。陈旧/损坏/查询失败锁一律保留或按 OS-03 规则核实，不误删有效锁。 |
| `listen` / `validateEndpoint` | `listen` 返回 `{socket, close}`；`validateEndpoint(home, record)` 读取公共 `socket` 字段并核对当前 home+SID 管道、锁实例/PID/创建时间；与共享 `local.endpoint`、`daemon.js` 的调用一致。 |
| `trackChild` / `terminate` | 入口 `trackChild` 保存首次 PID+CreationDate；选择器包装确保首次取证失败后不重试旧 PID；`terminate` 只按首次证据回收所持进程树，未跟踪/身份变化/部分失败抛错并附 `report`，不退回 `child.kill`。 |
| 端点记录字段 | 共享 daemon 写 `socket`；OS-03 运行时自带 `pipe.endpoint` / `requestEndpoint` 使用模块内部 `pipe` 字段（仅 OS-03 独立测试路径）。本接线统一按共享 `socket` 记录读写；共享层未调用 `pipe.endpoint`，无需改共享文件。 |
| 共享 daemon 认证比较 | 共享 `daemon.js` 的 `handle` 仍用 `req.auth === secret`（基线写法）；OS-03 `pipe.authorize` 用 `timingSafeEqual` 并校验 payload/实例号。本步控制器适配层使用 `pipe.authorize`；共享文件的改动由工程师决定，本步未改共享文件。已向工程师交接此差异与原生验证建议。 |
| 共享文件安全路径 | `common/files.readJSON` 与 `l0/state-files.readChecked` 使用 `O_NOFOLLOW`/`O_NONBLOCK` 和 `fstat` 的 `dev/ino/uid/mode` 比较；在原生 Windows 上的实际行为由本步原生测试 `shared CLI start/status/hello/quit` 一并覆盖，当前无 Windows 主机待实测。 |

## 3. 验收对照

| 验收点 | 实现与证据 |
| --- | --- |
| Windows 实现与 OS-01 契约一致 | `entry.test.js` 断言入口通过 `runtime()` 方法检查、14 个契约方法与 `createContract` 同一实现、无 this 绑定、平台层不加载 shared local/Store/Host/connect。 |
| 公共选择入口定位实现 | `entry.test.js` 在子进程中模拟 `process.platform='win32'`：存在 `windows/index.js` 时选到含客户端方法的入口（环境中的 `SKYLORE_PLATFORM` 不影响）；仅当模拟 `existsSync` 对入口返回 false 时回退 `runtime/contract.js`。 |
| 可复现的启动、请求、回执、状态和退出 | `lifecycle.test.js`：真实临时中文/空格 home，模拟 Windows 适配器 + 映射到临时 Unix socket 的命名管道；启动控制器、`hello`、`status.read`、经 `contract.connect` 检查完整 `receipt` 结构、带中文 payload 的回执、`runtime.quit` 后 `last-stop.json`/端点/锁清理、停止后新控制器复用同 home；另有真实 Node 子进程退出清理夹具。`entry.test.js` 核对 `launch` 参数与严格环境透传。原生 Windows 测试覆盖真实命名管道上的相同链路。 |
| 错误路径不误删有效锁 | `lifecycle.test.js` 竞争控制器 `LOCKED` 时锁与端点字节不变、原控制器继续服务；`errors.test.js` 损坏/非法锁在读取时 `LOCK_UNCONFIRMED` 且保留，停止时 `lockReleased:false`/`released:false` 且不删除锁；锁缺失返回 `OFFLINE`。 |
| 不误杀无关进程 | `lifecycle.test.js` 跟踪进程树只回收所持根及子进程；无关 PID 存活且创建时间不变、未被 kill；未跟踪句柄 `terminate` 抛 `PROCESS_UNVERIFIED`；控制器停止不触碰无关进程。 |
| 不降级身份检查 | `errors.test.js`：错误 secret/实例号/畸形 payload/非法帧均不触发 dispatch；篡改端点（管道名、实例号、PID、secret、fixture/dock 类型）与死/复用/查询失败的控制器均在连接前拒绝；`netImpl` 连接计数证明未发送凭据；损坏锁不被删除或当作陈旧。错误实例号时服务端回 `error:'STALE_INSTANCE'`、`committed:false`，但回执的 `instanceId` 是控制器自身实例号，因此客户端在解析错误码前先判 `BAD_REPLY`；`errors.test.js`（模拟）与 `native.test.js`（原生）均以裸帧同时断言服务端 `STALE_INSTANCE`/`committed:false`/`requestId`/`instanceId` 且未触发 dispatch。 |

## 4. 验证与状态

### 4.1 macOS 宿主：模拟验证（本步已实际执行）

2026-12-17，macOS 26.7.3 arm64，Node v24.24.0，`platform-core/`。执行 `bash 验证/OS-03-wire/verify-macos.sh`（退回修正后的复跑），证据目录 `验证/OS-03-wire/run.D0wdn5/`（TAP 与 stderr 文件）；修正前证据保留在 `验证/OS-03-wire/run.Muse3f/`。

| 套件 | tests | pass | fail | skipped | 说明 |
| --- | ---: | ---: | ---: | ---: | --- |
| `test/platform/windows/contract/*.test.js`（本步） | 13 | 11 | 0 | 2 | 2 项为原生 Windows 条件测试，macOS 跳过，不计通过 |
| `test/platform/windows/runtime/*.test.js`（OS-03） | 71 | 66 | 0 | 5 | 原生 Windows 条件测试跳过 |
| `test/platform/contract/*.test.js`（OS-01） | 10 | 10 | 0 | 0 | 公共选择器/读取/传输兼容 |
| `test/platform/windows/clients/*.test.js`（OS-05） | 11 | 6 | 0 | 5 | 入口与客户端模拟回归 |

全部测试文件 `node --check` 通过；`verify-macos.sh` 退出码 0。以上在 macOS 宿主以真实临时文件、真实 Node 进程退出、真实本机 socket 分片/连接验证；Windows ACL 与 `Win32_Process` 为注入模拟，命名管道名映射到临时 Unix socket。**不代表原生 Windows 结论；原生 Windows 待实测。**

### 4.2 原生 Windows：真实系统复验（待实测）

在原生 Windows 10/11（Node ≥24，系统自带 Windows PowerShell 5.1）的 `platform-core` 根目录执行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\验证\OS-03-wire\verify.ps1
```

预期检查点（脚本解析 TAP 统计并逐项核对 13 个必测名，全部满足才打印 PASS 并以 0 退出；非 Windows 退出码 2，不把模拟当实测）：

1. 原生 Windows 与 Node ≥24 / PowerShell 5.1 确认；4 个测试文件、`support.cjs`、退出夹具和交付源码/文档存在；
2. 运行 `entry/lifecycle/errors/native` 共 13 项，TAP 摘要 `tests 13, pass 13, fail 0, cancelled 0, skipped 0, todo 0`；
3. 原生断言点：默认系统适配器真实 ACL/私有目录/中文空格路径；真实命名管道上控制器启动、`hello`/`status.read`/中文回执、错误 secret/实例号拒绝且无副作用；第二控制器竞争 `LOCKED` 且锁内容不变；`runtime.quit` 后 `last-stop.json`、`runtime.json` 与 `controller.lock` 清理、`readEndpoint` 返回 `OFFLINE`；共享 CLI `start`→`status`→`rpc hello`→`rpc status.read`→`quit` 走公共平台选择器，后台进程真实退出。
4. 全部通过时打印 `CHECKPOINT 4/4 PASS: tests=13 pass=13 ... on native Windows` 并以 0 退出；缺文件、缺摘要、计数不符、跳过、失败或必测名缺失会打印 `FAIL:` 行及非零退出码。

原生 Windows 也建议同时运行既有的 `验证/OS-03/verify.ps1`（运行时 71 项）与 `验证/OS-05-windows/verify.ps1`（客户端/安装 11 项），覆盖底层进程树、锁并发、后台和 PowerShell 安装；本步未修改它们。共享 CLI 的 `start` 内部等待窗口为 27 秒（`core/l0/cli.mjs` 基线代码，本步未改），在较慢的 Windows 机器上每次启动/轮询还需经 PowerShell 读取 ACL；原生实测时请留意该窗口，本步测试的 `runCli` 超时与退出等待已分别留出 120s/30s 余量。

### 4.3 已验证 / 模拟 / 未覆盖

| 项目 | 状态 | 说明 |
| --- | --- | --- |
| 入口平铺导出、选择器 win32 分支与回退、无反向加载、launch 参数/环境透传 | **已验证（macOS 宿主，模拟平台分支）** | 子进程模拟 `process.platform`；真实临时文件；见 `run.D0wdn5/contract.tap` |
| 控制器启动/鉴权请求/回执/状态/quit/退出清理 | **已验证（模拟 Windows 适配器 + 真实临时文件/Unix socket）** | 2 项原生条件测试跳过，不计通过 |
| 锁不被误删、无关进程不被误杀、身份检查不降级 | **已验证（模拟适配器 + 真实文件/子进程）** | `errors.test.js`、`lifecycle.test.js`；底层进程树/锁并发另有 OS-03 66 项模拟通过 |
| 共享层回归（OS-01/OS-03/OS-05 测试） | **已验证（macOS 宿主）** | 92 项中 82 通过、10 项原生跳过、0 失败 |
| 原生 Windows 真实 ACL、命名管道、`Win32_Process`、PowerShell 5.1 | **待实测** | `native.test.js` 2 项与 `验证/OS-03-wire/verify.ps1` 已就绪；无 Windows 主机 |
| 共享 CLI/daemon 在原生 Windows 上的实际启动、锁、端点与退出 | **待实测** | `native.test.js` 第 2 项覆盖；未在本次环境执行 |
| 原生 Windows 共享文件安全路径（`common/files`、`state-files.readChecked`） | **待实测** | 由原生 CLI 链路间接覆盖；`O_NOFOLLOW`/fstat 字段行为需实机确认 |
| 域账户/漫游配置/非 NTFS/超长路径/EDR 拦截 | **未覆盖** | 失败闭合为对应错误码，需对应环境验证 |
| OS-04、Linux、WSL、跨机协同、新增托盘 | **延期/不涉及** | 按 T02 范围 |

## 5. 回退办法与边界

- 本步只写 `core/src/platform/windows/index.js`、`core/src/platform/windows/adapter/`、`core/test/platform/windows/contract/`、`docs/platform/OS-03-wire.md`、`验证/OS-03-wire/`。未改 OS-03 运行时模块、OS-05 客户端模块、共享层、安装脚本、`api/`、现役 Core/T01 或任何运行实例，无数据迁移。
- 回退：删除 `core/src/platform/windows/adapter/`、`core/test/platform/windows/contract/`、`docs/platform/OS-03-wire.md`、`验证/OS-03-wire/`，并把 `core/src/platform/windows/index.js` 恢复为原有的平铺转出（`...runtime`、`...contract`、`findCLI/executable/spawnClient`），或删除该入口让选择器回到 `windows/runtime/contract.js` 的仅运行时回退。保留 OS-03 运行时、OS-05 客户端与其它任务产物，不要整体重置仓库。
- 运行期副作用仅限测试创建的临时 home/socket 目录和子进程；退出时清理自建临时目录；不覆盖安装、不发布、不推送；沿用原生客户端与用户既有授权和审批，不新增 Agent 限制。
