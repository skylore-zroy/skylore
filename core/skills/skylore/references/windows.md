# 原生 Windows 接入

本页是 [Skylore Skill](../SKILL.md) 的原生 Windows 补充说明；团队配置见 [配置团队](team.md)，命令入口、安装器与边界见 [OS-05 Windows 文档](../../../../docs/platform/OS-05-windows.md)。原生 Windows 需要 Node.js >= 24 与系统自带的 Windows PowerShell 5.1，不使用 WSL，不依赖 macOS 应用或管理界面。

## 选择入口

- **源码副本**：在 `platform-core` 根目录用 PowerShell 执行 `.\skylore.ps1 <参数>`，或用 `& .\skylore.cmd <参数>`。两者都调用同一副本的 `core/l0/cli.mjs`，保留当前工作目录、标准输入、UTF-8 JSON 与退出码；不需要先安装。
- **用户级安装**（普通用户权限，只写当前用户目录）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\core\tools\windows\install-entry.ps1
```

  标准输出只有一行无 BOM UTF-8 的命令绝对路径，保存为 `$S`，之后用 `& $S here`；过程信息写标准错误，同为 UTF-8。默认安装到 `%LOCALAPPDATA%\Skylore\bin`；可用 `-InstallDir <绝对目录>` 指定隔离位置。安装器写入 `skylore-team.cmd`、`skylore-team.ps1`、`skylore-team.mjs` 与 `install.json`，并把共用 Skill 以目录联接放到 `${CODEX_HOME:-$USERPROFILE\.codex}\skills\skylore`，存在 `%USERPROFILE%\.claude` 时也联接其中的 Skill。它不改 PATH、不注册服务或自启动；已有不同的 `skylore-team` 入口、清单或 Skill 目标时会先报冲突并停止，不覆盖用户原有文件。
  - 编码约定：Windows PowerShell 5.1 的 `powershell.exe -File` 在输出被重定向时默认按 OEM/ANSI 代码页编码，父 PowerShell 也按自身的 `[Console]::OutputEncoding` 解码外部程序 stdout。由父 PowerShell 5.1 捕获安装器/卸载器输出前，先把 `[Console]::OutputEncoding` 设为无 BOM UTF-8，再读取；Node 等其它调用方按 UTF-8 解码（含中文/空格安装路径）：

```powershell
$previousEncoding = [Console]::OutputEncoding
try {
  [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
  $S = (& powershell -NoProfile -ExecutionPolicy Bypass -File .\core\tools\windows\install-entry.ps1 | Select-Object -Last 1).Trim()
} finally {
  [Console]::OutputEncoding = $previousEncoding
}
```
- **卸载**：`powershell -NoProfile -ExecutionPolicy Bypass -File .\core\tools\windows\uninstall-entry.ps1 [-InstallDir <绝对目录>]`。只删除清单内且内容/联接目标仍一致的条目与联接，保留用户数据、原有入口和其它文件；任一被修改即冲突退出。卸载前如需停用后台先经入口执行 `quit`。标准输出为无 BOM UTF-8 的 JSON `{ok:true,installDir,removed:[...]}`，中文/空格路径保持原字符；父 PowerShell 5.1 捕获时同样先设 `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)`，Node 等按 UTF-8 解码。
- `.cmd` 适合被 PowerShell 或其它进程直接调用，并原样继承二进制标准输入输出；但 `%*` 受 `cmd.exe` 引号规则限制。参数含引号、`&`、`|`、`;` 等复杂内容时优先用 `.ps1` 入口；PowerShell 中项目编号变量用 `$ProjectId`，避免覆盖内置 `$PID`。

## 隔离试跑

所有验证都显式指定同一组独立的 `--home`、临时目录与 `--fixture`，不触碰真实项目或正在使用的实例：

```powershell
$scratch = Join-Path $env:TEMP ('skylore 试跑 ' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path (Join-Path $scratch '中文 项目') -Force | Out-Null
$HomeDir = Join-Path $scratch '隔离 后台'
& .\skylore.ps1 --home $HomeDir --fixture --headless connections
& .\skylore.ps1 --home $HomeDir --fixture --headless connections --details
& .\skylore.ps1 --home $HomeDir --fixture --headless open (Join-Path $scratch '中文 项目')
& .\skylore.ps1 --home $HomeDir --fixture --headless status
& .\skylore.ps1 --home $HomeDir --fixture --headless quit
```

首次需要后台的 `open`/`commands` 会经本机用户态后台启动，`status` 复用同一实例，`quit` 回收后恢复离线。退出后确认后台已停止再处置自己的临时目录。

## 长文本与 UTF-8 标准输入

JSON 或长文本用参数 `-` 从标准输入传入。PowerShell 5.1 需先把管道编码设为无 BOM 的 UTF-8：

```powershell
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$body = @{ goal = '隔离验证任务'; acceptance = @('fixture 交付') }
$body | ConvertTo-Json -Depth 10 -Compress | & .\skylore.ps1 --id Key01 lead $ProjectId -
```

`.ps1` 入口在执行期间把输出编码设为 UTF-8 并在结束后恢复；`.cmd` 直接继承标准输入输出。调用返回 JSON，先检查 `ok` 与 `data`；未知送达用同一请求号查询 `receipt`，不要重复执行执行性命令。

## 客户端探测

`connections` 返回已有入口的 `{id,name}`；`connections --details` 列出全部内置候选，并区分：

- `source`/`discovered`：本机是否发现受支持的程序入口（不读取会话正文、不启动客户端、不发送测试消息）；
- `configuration`/`login`：本地模型配置或受支持客户端目录线索；未核实登录时为 `unknown`，不能把桌面可用当作后台已登录；
- `call`：仅 `connections --details PROJECT TASK` 可给出 `succeeded_for_task`，表示该任务当时存在与当前成员、会话、路由版本相符的成功记录，不代表现在必然可用；其它情况为 `unverified`。

Windows 平台导出 `findCLI(name)`、`executable(file)` 与 `spawnClient(exe,args,options)`。它接受 `codex`、`claude`、`dsh`、`kimi`，按当前 `PATH`（大小写不敏感、支持 `Path` 与引号/环境变量）和用户级回退目录查找。原生 PE 程序（`.exe`/`.com`）直接以 `shell:false` 启动；只识别标准 npm/cmd-shim 模板 `.cmd` 并转交 `node.exe` 原样传递 argv，不安全的 `.cmd`/`.bat`/`.ps1` 不会被列为可调用入口。探测只说明程序存在，登录线路与模型调用仍以 `connections --details` 和实际授权为准，不新增 Agent 权限、工具、会话或通信限制。

## 范围与验证

- 本适配只覆盖 macOS 与原生 Windows；OS-04、Linux、WSL、跨机协同与新增托盘延期。
- 原生 Windows 尚未在本次交付环境实测时，文档与验证记录必须标注“原生 Windows 待实测”，不能以 macOS 模拟代替真机结论。
- 原生一键验证入口：`powershell -NoProfile -ExecutionPolicy Bypass -File .\验证\OS-05-windows\verify.ps1`；本机静态/模拟验证和预期检查点见 [验证说明](../../../../验证/OS-05-windows/README.md)。
