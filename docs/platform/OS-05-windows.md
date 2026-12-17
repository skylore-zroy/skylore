# OS-05 · 原生 Windows 客户端、命令入口与安装

任务依据为 `platform-delivery/skills/skylore-platform/SKILL.md` 和 `platform-delivery/skills/skylore-platform/references/T02.md`。工作区为 `platform-core/`，沿用 [OS-01](OS-01.md) 公共接口与 [OS-03](OS-03.md) Windows 运行时；macOS 与共用查询见 [OS-05-common](OS-05-common.md)。

## 1. 交付范围与文件

| 路径 | 内容 |
| --- | --- |
| `skylore.ps1`、`skylore.cmd` | 副本根目录的原生 Windows 源码入口：用 `node.exe` 启动本副本 `core/l0/cli.mjs`，保留参数、UTF-8 标准输入输出与退出码 |
| `core/src/platform/windows/index.js` | OS-05 Windows 平铺入口：OS-03 运行时契约方法 + `findCLI`/`executable`/`spawnClient` |
| `core/src/platform/windows/clients.js` | Windows 客户端发现、原生程序/命令脚本分类、PATH 补充与启动 |
| `core/tools/windows/install-entry.ps1` | 用户级安装：命令入口 + Skill 目录联接 + 清单，依赖与冲突预检 |
| `core/tools/windows/uninstall-entry.ps1` | 用户级卸载：只删除清单内已核对内容/目标的条目与联接 |
| `core/skills/skylore/references/windows.md` | Skill 的原生 Windows 接入说明（入口、安装卸载、隔离试跑、UTF-8 stdin、客户端探测） |
| `core/test/platform/windows/clients/` | 6 项跨主机模拟/真实子进程测试 + 5 项原生 Windows 条件测试（既有客户端与安装/卸载用例，保持原路径供其他步骤引用） |
| `core/test/platform/windows/installation/` | 6 项跨主机静态/安全边界/缺少依赖测试 + 2 项原生 Windows 源码入口/安装卸载用例 |
| `验证/OS-05-windows/verify.ps1` | 原生 Windows 一键验证入口（5 个测试文件、19 项必测） |
| `验证/OS-05-windows/README.md` | 运行步骤、预期检查点、实测/模拟/未覆盖清单 |
| `验证/OS-05-windows/manifest.sha256` | 本项交付文件的 SHA-256 清单，由静态测试校验 |
| `docs/platform/OS-05-windows.md` | 本文件 |

保持现役 Core、`api/`、T01 读取接口、会话/成员/调度/安装与运行实例原状；不改 `core/l0/cli.mjs`、共享入口或 OS-03 运行时模块。本次只做 macOS 与原生 Windows；OS-04、Linux、WSL、跨机协同和新增托盘延期。

## 2. Windows 语义依据

- **启动不经过 shell**：Node.js 在 Windows 上以 `shell:false` 直接创建进程；`child_process` 明确说明 `.bat`/`.cmd` 不能在没有 shell 的情况下执行，2024-04-10 安全版本（CVE-2024-27980）改为对这类脚本直接报 `EINVAL`，而 `shell:true` 会把参数拼成一条命令交给 `cmd.exe`。因此公共层保持 `shell:false`，平台只对**可核实**的命令脚本做直接分派，不拼接 shell 命令。参考：
  <https://nodejs.org/api/child_process.html>
  <https://nodejs.org/en/blog/vulnerability/april-2024-security-releases-2>
- **原生程序与命令脚本的区分**：Windows 的 `CreateProcess` 直接执行 PE 程序（本模块接受 `.exe`、`.com`）；`.cmd`/`.bat` 由 `cmd.exe` 解释，`.ps1` 由 PowerShell 解释。它们与原生程序的 argv、退出码、标准输入输出和引号规则不同，不能混为一类。路径规则与保留字符参考 Windows 文件名文档：
  <https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file>
- **npm 命令脚本模板**：npm 全局安装的 CLI 在 Windows 上通常生成 `codex.cmd`、`claude.cmd` 等 shim（`cmd-shim`），内容把 `%*` 交给本地 `node.exe` 或 PATH 中的 `node` 执行一个 JavaScript 入口。模块只识别标准 `cmd-shim` 模板（`:find_dp0`、`SET dp0=%~dp0`、`%_prog%`、唯一以 `%*` 结尾的调用行）以及 `@node "%~dp0\…" %*` 直接模板，并直接以 `node.exe` 启动其中的 JavaScript 目标，不执行 `.cmd` 本身。其余 `.cmd`、`.bat`、`.ps1` 以及含额外命令、相对越界目标、不存在的目标、非 JS 目标的脚本一律不列为可调用入口。参考 npm `cmd-shim`：
  <https://github.com/npm/cmd-shim>
- **PowerShell 入口与编码**：Windows PowerShell 5.1 按 BOM 识别 UTF-8 脚本，系统自带解释器为 `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`；PowerShell 管道到原生命令的编码由 `$OutputEncoding` 控制，外部命令输出到 PowerShell 的捕获编码由 `[Console]::OutputEncoding` 控制。参考：
  <https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_powershell_exe?view=powershell-5.1>
  <https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_character_encoding?view=powershell-5.1>
- **重定向输出的统一编码约定**：Windows PowerShell 5.1 的 `powershell.exe -File` 在标准输出被重定向时默认按系统 OEM/ANSI 代码页编码；父 PowerShell 也按自身的 `[Console]::OutputEncoding` 解码外部程序 stdout，二者不一致会让含中文/空格路径变成乱码。安装器与卸载器在输出前把 `[Console]::OutputEncoding` 设为无 BOM UTF-8；标准输出/错误被重定向时直接向标准句柄写入 UTF-8 字节，交互式运行时则切换到 UTF-8 控制台代码页并正常显示 Unicode。两者 stdout/stderr 都是无 BOM UTF-8：Node 等调用方按 UTF-8 解码；由 PowerShell 5.1 捕获时，调用方须先把 `[Console]::OutputEncoding` 设为同一无 BOM UTF-8 再执行（见 4.1、4.4 与 Skill 说明）。
- **目录联接**：Windows 用户级 Skill 入口使用 NTFS 目录联接（Junction），创建和删除不需要管理员权限；非 NTFS 或不允许联接的位置失败闭合，不覆盖已有目录。参考：
  <https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/mklink>

## 3. 公共入口与客户端接口

### 3.1 平铺入口

`core/src/platform/windows/index.js` 只在 `process.platform === 'win32'` 被 `core/src/platform/index.js` 选中，平铺转出：

- OS-03 运行时契约的 14 个方法：`defaultHome`、`privateDir`、`ownedDirectory`、`checkedFile`、`protectFile`、`syncDir`、`exclusively`、`launch`、`listen`、`validateEndpoint`、`connect`、`isGone`、`trackChild`、`terminate`；同时保留运行时模块的实现标记、错误码与辅助导出。契约方法覆盖同名 drop-in，保持 OS-01 公共接口语义。
- 三个客户端方法：`findCLI`、`executable`、`spawnClient`。模块内是闭包，不依赖 `this`，可否被解构后直接调用。
- 若 `windows/index.js` 不存在，选择器仍回退到 `windows/runtime/contract.js` 的运行时对象，可离线 fixture 启动但不能进行真实连接；这是开发中的回退路径，本步已提供完整入口。

### 3.2 `executable(file)` 与 `findCLI(name)`

- `executable(file)`：仅接受绝对路径、存在的普通文件（符号链接按目标文件判断）；`.exe`/`.com` 视为原生程序；`.cmd` 只有在符合第 2 节可核实模板且 JS 目标存在、位于 shim 同目录下时才为真；`.bat`/`.ps1` 与其它脚本返回 `false`，绝不抛异常。
- `findCLI(name)`：同步接收 `codex`、`claude`、`dsh`、`kimi` 之一，返回可运行的绝对路径或空串。搜索顺序：
  1. 当前 `PATH`（键名大小写不敏感，支持 `Path`；仅绝对路径项；去除成对引号并展开 `%VAR%`；保持目录顺序）；
  2. 用户级回退目录：`%USERPROFILE%\.local\bin`、`%LOCALAPPDATA%\Microsoft\WinGet\Links`、`%APPDATA%\npm`、`%USERPROFILE%\.bun\bin`、`%USERPROFILE%\.npm-global\bin`、`%USERPROFILE%\scoop\shims`、`%USERPROFILE%\.local\share\codex\bin`、`%USERPROFILE%\.codex\bin`、`%SystemRoot%\System32`；
  3. 客户端专用候选：`kimi` 加 `%USERPROFILE%\.kimi\bin`；`dsh` 加 `%LOCALAPPDATA%\Programs`、`%ProgramFiles%`、`%ProgramFiles(x86)%` 下 `DeepSeek Harness`/`deepseek-harness` 的 `resources\runtime\cli\bin` 与 `bin`。
  同一目录内按 `.exe`、`.com`、`.cmd` 查找，找到的第一个可调用入口即返回；不安全的脚本被跳过并继续向后查找。发现入口只说明程序存在，不代表已登录或模型线路可用；`connections --details` 的配置/登录/调用证据规则与 [OS-05-common](OS-05-common.md) 相同，不启动客户端、不读取会话正文、不发起模型调用。开发副本可直接用 `& node.exe $cli`。

### 3.3 `spawnClient(exe,args,options)`

- 同步返回 Node `ChildProcess`。保留调用方的 `cwd`、独立 argv 元素、`env`、`stdio`、`windowsHide`；强制 `shell:false`；`group` 被忽略（Windows 不创建可见控制台，也不因 `group` 新建控制台/进程组；进程树由 OS-03 的 PID+CreationDate 跟踪与回收）。`windowsHide` 未提供时默认 `true`，显式 `false` 保留。
- 原生程序直接 `spawn(exe, args)`。npm shim 转交为 `spawn(node, [脚本, ...args])`：优先 shim 目录内 `node.exe`，否则使用当前运行 Node 的绝对路径；argv 不经过 shell、不增删参数。不附加审批、模型、权限或会话参数。
- PATH 补充：在调用方提供的 env 副本上补充 `dirname(exe)`、系统 `System32`、`WindowsPowerShell\v1.0` 与 3.2 的用户回退目录；保持现有 PATH 键名（如 `Path`）且只保留一个大小写变体；不把宿主 `process.env` 合并进调用方显式提供的隔离环境。
- 参数/选项校验失败抛 `INVALID_ARGS`/`INVALID_OPTIONS`；不可调用的文件抛 `CLIENT_UNSUPPORTED`，不以 shell 回退或猜测执行。
- 公共层 `startClient` 在启动后立即 `platform.trackChild`，异常时关闭输入并报告 `CLIENT_TRACK_FAILED`；`stopClient` 等待 `platform.terminate` 的异步树回收结果，失败报告 `STOP_FAILED`。Windows 侧由 OS-03 `trackChild` 记录 PID+CreationDate、`terminate` 回收整棵树，不伪造成功。

### 3.4 源码入口与 Skill 接入

- 副本根目录提供 `skylore.ps1` 与 `skylore.cmd`，对应 macOS 的 `./skylore`：`skylore.ps1` 用 `$PSScriptRoot` 定位 `core\l0\cli.mjs`，通过 `@args` 原样转发参数数组，识别管道输入时以无 BOM UTF-8 设置 `$OutputEncoding`，执行期间把 `[Console]::OutputEncoding` 设为 UTF-8 并在结束后恢复；`skylore.cmd` 以 `%~dp0` 定位同一 CLI，检查 `node.exe` 与 `cli.mjs` 是否存在，存在时执行 `node.exe "%~dp0core\l0\cli.mjs" %*` 并传回退出码。两者均为纯 ASCII，允许仓库路径含中文与空格；缺少 `node.exe` 或 CLI 时向标准错误报告并以 127 退出，不经过第二层 shell。
- `.cmd` 的 `%*` 受 `cmd.exe` 引号规则限制，参数含复杂特殊字符时用 `.ps1` 入口或源码 `& node.exe $Cli`；PowerShell 中项目编号变量用 `$ProjectId`，JSON 经 `-` 与 UTF-8 stdin 传入。安装后命令名为 `skylore-team`，入口语义与源码入口一致。
- Skill 的 Windows 接入说明位于 `core/skills/skylore/references/windows.md`，覆盖入口选择、安装/卸载、隔离试跑、长文本 UTF-8 标准输入和客户端探测。共用 `core/skills/skylore/SKILL.md` 与 `team.md` 由 OS-05-common 维护；按工程师核对建议，在 `SKILL.md` 的入口段补充指向 `references/windows.md` 的链接，保留原有安装入口与 `& node.exe $Cli` 直调方式，`team.md` 未改。

## 4. 用户级安装、入口与卸载

### 4.1 安装器

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\core\tools\windows\install-entry.ps1 [-InstallDir <绝对目录>]
```

- 默认安装目录 `%LOCALAPPDATA%\Skylore\bin`；不写系统目录、不改 PATH、不注册服务/自启动、不需要管理员权限。标准输出只有一行无 BOM UTF-8：安装后的命令绝对路径（`…\skylore-team.cmd`）；过程信息写标准错误，同为无 BOM UTF-8。父 PowerShell 5.1 捕获该行前先把 `[Console]::OutputEncoding` 设为 `[Text.UTF8Encoding]::new($false)`（4.4 示例）；Node 等调用方按 UTF-8 解码。
- 校验原生 Windows、`node.exe` 在 PATH 且版本 >=24、源码 `core/l0/cli.mjs` 与 `core/skills/skylore` 存在。
- 在创建首个文件/联接前完成全部预检：安装目录或父级不是目录、已有同名入口内容不同、清单不是本安装器格式、Skill 目标存在但不是指向当前 Skill 的目录联接、Skill 父级是文件，任一情况都停止且不写入；不覆盖用户原有的 `skylore` 命令或其它文件。
- 相同来源与内容重复执行幂等：入口文件跳过重写，Skill 联接保留，清单更新；若源码副本路径或入口内容变化导致与已有入口不同，按冲突停止，需先卸载旧安装。
- 写入三个入口文件与 `install.json`，并把共用 Skill 以目录联接放到 `${CODEX_HOME:-%USERPROFILE%\.codex}\skills\skylore`，以及存在的 `%USERPROFILE%\.claude\skills\skylore`（与 macOS 安装脚本一致，不存在 `.claude` 时不创建）。
- 清单记录 `version/kind/sourceRoot/cli/node/nodeVersion/command/entries(name+sha256)/skills(path+target)/createdAt`。

### 4.2 入口文件与语义

- `skylore-team.cmd`（纯 ASCII）：`node.exe "%~dp0skylore-team.mjs" %*` 并传回退出码。ASCII 内容避免批处理受代码页影响；`%~dp0` 在运行时解析安装目录，允许用户名/安装目录含中文与空格。标准输入输出直接继承，UTF-8 JSON 与退出码不被改写。
- `skylore-team.mjs`（UTF-8）：内嵌本副本 `core/l0/cli.mjs` 绝对路径（JSON 转义），把 `process.argv[1]` 替换为 CLI 路径后直接 `import` 同一个 CLI 模块；工作目录、stdin、stdout/stderr、退出码与全部全局选项原样保留，不经过第二层进程。
- `skylore-team.ps1`（UTF-8 BOM，供 Windows PowerShell 5.1 正确读取含中文的绝对路径）：`& node.exe $cli @args` 按参数数组转发；有管道输入时以无 BOM UTF-8 设置 `$OutputEncoding` 并把 `$input` 送入 node stdin；执行期间将 `[Console]::OutputEncoding` 设为 UTF-8 以读取 UTF-8 JSON，结束后恢复。数组参数保真优于 `.cmd` 的 `%*`，适合 PowerShell 内含特殊字符的 argv；`.cmd` 适合 `& $S` 直接调用及外部进程直接继承二进制 stdin/stdout。两者都调用同一 CLI。
- 后台启停沿用 CLI 命令：首次 `open`/`commands` 在需要时经 OS-03 `platform.launch` 以 `process.execPath` + `core/src/l0/daemon.js` 分离启动隐藏控制台的用户态后台；`status` 复用同一实例，`quit` 经单实例锁与实例编号核对后回收后台并返回离线。安装器不常驻、不创建计划任务或服务。
- 文档与 Skill 约定长文本/JSON 使用参数 `-` 及 UTF-8 stdin（PowerShell 中先设 `$OutputEncoding`，见共用 Skill）；PowerShell 中项目 ID 用 `$ProjectId`。`.cmd` 的 `%*` 受 cmd 自身引号规则限制，含嵌入双引号等复杂 argv 时使用 `.ps1` 入口或源码入口；这也是不把任意 `.cmd`/`.bat` 当作安全可执行入口的原因。

### 4.3 卸载器

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\core\tools\windows\uninstall-entry.ps1 [-InstallDir <绝对目录>]
```

- 读取清单并逐项核对：入口文件必须仍存在且 SHA-256 与清单一致；Skill 目标必须仍是指向清单所记目标的目录联接。任一被用户修改/替换即打印冲突并以非零退出，不删除任何条目。
- 核对全部通过后才删除清单内入口、Skill 联接与清单本身；安装目录为空时一并删除，不删除用户的 `.codex`/`.claude` 父目录或其它文件。标准输出为无 BOM UTF-8 的 JSON `{ok:true,installDir,removed:[...]}`，其中含中文/空格的路径保持原字符；父 PowerShell 5.1 捕获时同样先把 `[Console]::OutputEncoding` 设为 `[Text.UTF8Encoding]::new($false)`，Node 等按 UTF-8 解码。
- 不停止正在运行的后台；如需停用先用入口执行 `quit`。卸载后可保留或清理临时 `--home` 目录；不会触碰现役 Core、T01 或真实安装。

### 4.4 按文档完成隔离安装、启停、状态查询与安全卸载

以下示例全程只使用临时安装目录、独立 `--home` 与 `--fixture`，不覆盖默认安装或运行实例：

```powershell
# 0. 与安装器/卸载器使用同一编码约定：捕获子进程输出前先设无 BOM UTF-8
$previousEncoding = [Console]::OutputEncoding
$utf8 = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = $utf8
try {
  # 1. 隔离安装到临时目录，标准输出为 UTF-8 编码的命令绝对路径
  $scratch = Join-Path $env:TEMP ('skylore os05 ' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $scratch -Force | Out-Null
  $InstallDir = Join-Path $scratch '安装 目录'
  $S = (& powershell -NoProfile -ExecutionPolicy Bypass -File .\core\tools\windows\install-entry.ps1 -InstallDir $InstallDir | Select-Object -Last 1).Trim()
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $S -PathType Leaf)) { throw 'install failed' }

  # 2. 独立 home 与临时项目启停、状态查询
  $HomeDir = Join-Path $scratch '隔离 后台'
  $ProjectDir = Join-Path $scratch '中文 项目'
  New-Item -ItemType Directory -Path $ProjectDir -Force | Out-Null
  & $S --home $HomeDir --fixture --headless connections --details
  & $S --home $HomeDir --fixture --headless open $ProjectDir
  & $S --home $HomeDir --fixture --headless status
  & $S --home $HomeDir --fixture --headless quit

  # 3. 核对后安全卸载：只删除本安装拥有的入口、Skill 联接与清单
  $removed = (& powershell -NoProfile -ExecutionPolicy Bypass -File .\core\tools\windows\uninstall-entry.ps1 -InstallDir $InstallDir | Select-Object -Last 1)
  if ($LASTEXITCODE -ne 0) { throw 'uninstall failed' }
  $removed | ConvertFrom-Json | Out-Null
} finally {
  [Console]::OutputEncoding = $previousEncoding
}
```

缺少依赖时安装器在写入前失败：PATH 中没有 `node.exe`、`node.exe` 主版本低于 24、缺少 `core/l0/cli.mjs` 或 `core/skills/skylore` 都会在写入前以非零退出并输出对应 `Skylore install: ...` 错误，不创建安装目录或 Skill 联接（缺少源文件时先 `Test-Path` 再 `Resolve-Path`，不会抛原生终止错误）。源码入口在缺少 `node.exe`/CLI 时以 127 退出。已存在不同的 `skylore-team` 入口、清单格式不符或 Skill 目标不是指向当前 Skill 的目录联接时，安装器停止且不写入；卸载器遇到入口内容被修改或联接指向别处时停止且不删除任何条目。示例中未设置 `$OutputEncoding` 的步骤只做字节/JSON 探测；向 `-` 传入中文 JSON 时按 Skill 说明先设 `$OutputEncoding = [Text.UTF8Encoding]::new($false)`。

## 5. 验证

### 5.1 本机（macOS 宿主）执行记录

```bash
cd platform-core
node --test --test-concurrency=1 core/test/platform/windows/clients/*.test.js core/test/platform/windows/installation/*.test.js
```

本机 Node v24.24.0 macOS 26.7.3 arm64：`tests 19`、`pass 12`、`fail 0`、`skipped 7`。12 项通过包括 6 项真实临时文件与真实 Node 子进程的客户端模拟测试，以及 6 项跨主机静态/安全边界/缺少依赖测试；7 项原生 Windows 测试（`clients/native.test.js` 2 项、`clients/install.test.js` 3 项、`installation/native.test.js` 2 项）跳过，不计为通过。另检查 `node --check`、安装/验证/源码入口 PowerShell 文件与 `skylore.cmd` 纯 ASCII、`git diff --check`。结果与 TAP 证据见 `验证/OS-05-windows/results-macos-2026-12-17-r2.txt`（本轮复核补差复验为 `results-macos-2026-12-17-r3.txt`）、`验证/OS-05-windows/run.*/`（首轮 `run.myWHvY/`、第二轮 `run.SeMRWD/` 保留）；交付文件哈希见 `验证/OS-05-windows/manifest.sha256`。

### 5.2 原生 Windows 一键验证（待实测）

```powershell
cd platform-core
powershell -NoProfile -ExecutionPolicy Bypass -File .\验证\OS-05-windows\verify.ps1
```

预期四检查点与 19 项必测名见 `验证/OS-05-windows/README.md`；全部通过时输出 `CHECKPOINT 4/4 PASS: tests=19 pass=19 fail=0 skipped=0 cancelled=0 todo=0 requiredTests=19 on native Windows` 并以 0 退出。原生测试覆盖：真实 `.cmd` 模板识别与不安全脚本拒绝；真实原生/node 子进程 argv、cwd、env、UTF-8 stdin；真实安装器/卸载器（幂等、冲突不落盘、联接、旧入口保留、修改条目卸载失败闭合）；安装后的 `.cmd` 与 `.ps1` 入口在独立 `--home --fixture --headless` 下完成 `connections`/`--details`、`open` 中文空格与含 `&` 路径、同实例 `status`、中文 JSON stdin `lead`、`wait` 至 `delivery_ready`（review/delivery 成功）、`receipt`、`restart` 后结果/attempts 保持、`quit` 后后台退出、错误命令 JSON 与退出码；根目录 `skylore.cmd`/`skylore.ps1` 源码入口的完整隔离生命周期及缺少 `node.exe` 以 127 退出；安装目录含中文空格且已有无关文件时安装成功、卸载只删自有条目并保留无关数据、缺少 `node.exe` 时在写入前失败、篡改清单格式时卸载失败闭合。

### 5.3 验证状态矩阵

下表中标注“待实测”的原生 Windows 项均为**原生 Windows 待实测**（本交付环境无 Windows 主机），不计为已通过。

| 项目 | 状态 | 证据/说明 |
| --- | --- | --- |
| 平铺入口与 OS-03 契约/三客户端方法加载 | **已验证（模拟）** | `clients.test.js` 第 1 项；入口已存在后 win32 选择器走合并对象，runtime-only 回退仍在 |
| 原生/命令脚本分类、PATH 引号/环境变量/回退、用户目录 | **已验证（模拟）** | `clients.test.js` 第 2-3 项；Windows 路径用注入 `path.win32` 与模拟 stat 验证 |
| npm 命令脚本转交 node、argv/stdin/退出码、`spawnClient` 选项与 PATH 补充 | **已验证（模拟/真实子进程）** | `clients.test.js` 第 4-6 项；真实 Node 子进程与真实临时文件，命令脚本解析为平台模拟路径 |
| 根目录 `skylore.ps1`/`skylore.cmd` 源码入口语法与动态路径 | **已验证（静态）** | `installation/static.test.js` 第 1、5 项；动态路径、ASCII、参数/stdin/退出码转发、缺少 `node.exe`/CLI 时 127 退出 |
| 安装器/卸载器 UTF-8 输出约定、预检顺序与来源缺失提示 | **已验证（静态）** | `installation/static.test.js` 第 2、3 项；无 BOM UTF-8 输出助手、重定向/交互分支、`Test-Path` 先于 `Resolve-Path`、文档与 Skill 参考统一约定 |
| 缺少依赖（无 node、缺失 shim 目标、缺失 PATH、不安全脚本）失败闭合 | **已验证（模拟/静态）** | `installation/static.test.js` 第 5 项；真实临时文件与模拟 Windows 路径中文/空格；原生安装器缺 node、缺 CLI/Skill 用例待实测 |
| 安装器/卸载器/入口/CLI 全流程与源码入口真实 Windows 行为 | **待实测** | `installation/native.test.js` 2 项、`install.test.js` 3 项与 `native.test.js` 2 项在 macOS 跳过；`verify.ps1` 未在 PS5.1 执行，仅静态一致性与 ASCII 检查；原生断言已按 UTF-8 输出约定检查无 U+FFFD 并回读卸载 JSON 路径 |
| Skill Windows 接入说明与交付清单 | **已验证（静态）** | `installation/static.test.js` 第 3、4、6 项；`references/windows.md`、`verify.ps1` 必测名/计数、`manifest.sha256` |
| 真实客户端（Claude/Codex/DeepSeek Harness/Kimi）安装与登录线路 | **未覆盖** | 发现仅返回入口路径；不验证登录、模型或付费调用 |
| `.bat`/`.ps1` 客户端脚本、非标准 shim | **设计上不列为入口** | 无 shell 安全分派；需要时使用源码/npm 标准 shim 或原生程序 |
| 非 NTFS、域账户/漫游配置、超长路径（>260）、安全软件拦截 | **未覆盖** | 默认本机 NTFS + 用户配置；失败闭合为错误码 |
| OS-04、Linux、WSL、跨机协同、新增托盘 | **延期/不涉及** | 按 T02 范围 |

### 5.4 工程师核对结论与同步影响

工程师只读核对了副本根目录 `skylore.ps1`、`skylore.cmd` 与 `core/skills/skylore/references/windows.md`，并指出 8 项新增安装测试未登记到 OS-07 清单。核对结果与处理：

- 两个源码入口与 `references/windows.md` 均存在且与文档约定一致；共用 `SKILL.md` 原缺指向 `references/windows.md` 的链接，已补充并保留现有 Node 直调方式。
- `core/test/platform/windows/installation/static.test.js` 6 项静态/模拟与 `installation/native.test.js` 2 项原生测试原先未登记在 `core/tools/test/platform.tsv`，会使 OS-07 完整离线对照因测试文件集合变化而失败。已补齐 8 行登记，并把 `core/test/platform/darwin/regression/coverage.test.js` 中 Windows 原生层选中数断言由 12 更新为 14。
- 同步影响：OS-07 清单由 315 项增至 323 项（`windows-sim` 86→92，`windows` 12→14）；macOS 完整复跑 [check.9mxtuH](../../验证/OS-07-macos/check.9mxtuH/) 选中 309 项全部通过，`headless` [check.4yC1j5](../../验证/OS-07-macos/check.4yC1j5/) 307 项全部通过，`windows-sim` [check.BoDUj0](../../验证/OS-07-macos/check.BoDUj0/) 92 项全部通过，离线对照通过。原生 Windows 14 项仍为未运行/待实测，模拟与静态结果不替代真机结论。

### 5.5 复核退回项整改

独立复核指出的阻塞问题为：安装器/卸载器在 Windows PowerShell 5.1 重定向标准输出时未显式设置 UTF-8，含中文安装路径会变成 OEM/ANSI 乱码，导致原生测试精确断言失败，文档中的捕获示例也受父 PowerShell 解码编码影响。整改如下：

- `install-entry.ps1`、`uninstall-entry.ps1` 在首次输出前把 `[Console]::OutputEncoding` 设为无 BOM UTF-8，并统一经 `Write-Utf8Output`/`Write-Utf8Error` 输出：重定向时直接向标准输出/错误句柄写 UTF-8 字节，交互式时使用 UTF-8 控制台代码页；安装器标准输出为命令绝对路径，卸载器标准输出为 JSON，二者及标准错误均为无 BOM UTF-8。
- 文档 4.1、4.3、4.4 与 `core/skills/skylore/references/windows.md` 写明同一编码约定；父 PowerShell 5.1 捕获前先设 `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)`，示例先在父会话设置并恢复，Node 等按 UTF-8 解码。
- `clients/install.test.js`、`installation/native.test.js` 对安装器 stdout 与卸载器 JSON 的断言改为先检查不含 U+FFFD 替换字符，再精确比对命令路径，并回读卸载 JSON 的 `installDir` 与 `removed` 含中文路径条目；原有测试名称与数量保持不变。
- 同时采纳非阻塞建议：安装器先 `Test-Path` 检查 `core/l0/cli.mjs` 与 `core/skills/skylore`，再用 `Resolve-Path`，缺失时输出 `Skylore install: missing ...`；静态测试检查该顺序，原生测试补充缺 CLI/缺 Skill 时在写入前失败的用例。共用 `SKILL.md` 已存在指向 `references/windows.md` 的链接，本轮未改共用 Skill 文件。
- 已更新 `验证/OS-05-windows/manifest.sha256` 与 macOS 结果记录；原生 Windows 仍如实标注待实测。

### 5.6 复核退回关联缺陷整改（r3）

独立复核指出原生 Windows 用例把项目目录路径当作项目 ID 传给后续 CLI 命令：`core/l0/cli.mjs` 的 `open` 接收目录路径并返回生成的 `projectId`，其余 `lead`/`wait`/`receipt`/`read`/`restart` 只按 `projectId` 查找已打开项目，原生执行时会收到 `NO_PROJECT`。本轮只修正测试参数来源，不改生产实现或协议：

- `clients/install.test.js`、`installation/native.test.js` 的 `open` 仍传目录路径 `SKYLORE_TEST_PROJECT`；取得 `opened.projectId` 后写入测试环境 `SKYLORE_TEST_PROJECT_ID`；
- 后续 `lead`、`wait`、`receipt`、`read`、`restart` 的项目参数全部改用 `SKYLORE_TEST_PROJECT_ID`；第二个项目仍以目录路径 `open`，其隔离断言不变；
- 测试名称与数量未变（仍为 5 个文件 19 项、19 个必测名），未改 `verify.ps1`；更新 `manifest.sha256` 与本文件、`验证/OS-05-windows/README.md`，重跑受影响套件：macOS 宿主 `tests 19 / pass 12 / fail 0 / skipped 7`（7 项原生 Windows 仍显式跳过），结果见 `验证/OS-05-windows/results-macos-2026-12-17-r3.txt` 与新的 `run.*/` 证据目录；原生 Windows 仍待实测。

## 6. 回退与边界

- 本步写入范围：根目录 `skylore.ps1`、`skylore.cmd`，`core/src/platform/windows/index.js`、`core/src/platform/windows/clients.js`，`core/tools/windows/`，`core/skills/skylore/references/windows.md`，`core/test/platform/windows/clients/`、`core/test/platform/windows/installation/`，`docs/platform/OS-05-windows.md`，`验证/OS-05-windows/`。按核对结论补充共用 `core/skills/skylore/SKILL.md` 中的 `references/windows.md` 链接，并同步 `core/tools/test/platform.tsv`、`core/test/platform/darwin/regression/coverage.test.js` 与本文件；`team.md` 未改。未改 `api/`、`core/l0/cli.mjs`、`core/src/l0/*`、`core/src/l2/*`、`core/src/v2/*`、OS-03 运行时、真实安装或运行实例；未发布、未推送。
- 回退：删除上述新增文件即可恢复 win32 选择器到 runtime-only 回退；已用安装器安装的用户先执行 `uninstall-entry.ps1`，再删除源码副本。无存储、协议或会话格式迁移，不影响现役 Core 与 T01。
- 运行期副作用仅限调用方指定的临时 `--home`/`--fixture`/临时目录与本次安装目录；孤儿锁保留供检查；不删除有效锁、不清理无关进程、不弱化身份校验、不新增 Agent 权限或工具限制。
