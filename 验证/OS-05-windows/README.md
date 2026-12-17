# OS-05 Windows 验证入口与检查点

本目录对应 T02 的 OS-05 原生 Windows 部分（源码入口、客户端发现与启动、用户态安装/卸载、Skill 接入和隔离项目全流程）。完整设计、边界和回退见 `platform-core/docs/platform/OS-05-windows.md`，Skill 接入说明见 `platform-core/core/skills/skylore/references/windows.md`。

## 1. 本机（macOS）静态 + 模拟验证

```bash
cd platform-core
node --test --test-concurrency=1 core/test/platform/windows/clients/*.test.js core/test/platform/windows/installation/*.test.js
```

预期（macOS 26.7.3 arm64，Node v24.24.0）：

- `tests 19`、`pass 12`、`fail 0`、`skipped 7`；
- 12 项通过：
  - `clients/clients.test.js` 6 项：使用真实临时文件与真实 Node 子进程的模拟测试——平铺入口、原生程序与命令脚本分类、PATH 引号/环境变量/用户目录回退、npm 命令脚本转交 node 并保持 argv/stdin/stdout/退出码、`spawnClient` 参数与 `shell:false`/`windowsHide`/忽略 `group`、真实子进程往返；
  - `installation/static.test.js` 6 项：根目录 `skylore.ps1`/`skylore.cmd` 的纯 ASCII 与参数/UTF-8 stdin/退出码/缺依赖 127 退出约定、安装器与卸载器的无 BOM UTF-8 输出约定（重定向/交互分支、stdout/stderr 助手、`Test-Path` 先于 `Resolve-Path`）/预检顺序/用户数据边界、Skill 参考与文档入口（含父 PowerShell 捕获前的 `[Console]::OutputEncoding` 编码约定）、`verify.ps1` 与 5 个测试文件的必测名/预期计数一致性、缺少依赖与中文/空格路径的模拟发现、`manifest.sha256` 完整性；
- 7 项跳过的是仅原生 Windows 条件测试：`clients/native.test.js` 2 项、`clients/install.test.js` 3 项、`installation/native.test.js` 2 项（`skip=process.platform!=='win32'`），**不是通过**；
- 本机实际结果记录见 `results-macos-2026-12-17-r3.txt`（上一轮 `results-macos-2026-12-17-r2.txt`、首轮 `results-macos-2026-12-17.txt` 保留），TAP 证据见 `run.*/`（首轮 `run.myWHvY/`、第二轮 `run.SeMRWD/` 保留，本轮新目录见结果文件）。

只跑跨主机模拟与静态测试（不显示原生跳过）：

```bash
node --test --test-concurrency=1 core/test/platform/windows/clients/clients.test.js core/test/platform/windows/installation/static.test.js
```

## 2. 原生 Windows 一键验证（待实测）

要求：原生 Windows 10/11、Node.js >= 24、系统自带 Windows PowerShell 5.1，普通用户权限，不使用 WSL。安装器只写 `-InstallDir`（默认 `%LOCALAPPDATA%\Skylore\bin`）与当前用户 Skill 目录，验证全部使用临时目录与独立 `--home`/`--fixture`，不覆盖用户现有入口或客户端设置。

```powershell
cd platform-core
powershell -NoProfile -ExecutionPolicy Bypass -File .\验证\OS-05-windows\verify.ps1
```

预期检查点：

1. `CHECKPOINT 1/4 native Windows confirmed (OS=Windows_NT)`；非 Windows 退出码 2，不把模拟当实测。
2. `CHECKPOINT 2/4 node=<版本> powershell=5.1... testFiles=5 requiredTests=19`。
3. `CHECKPOINT 3/4 running OS-05 Windows source-entry/client/installer/fixture tests (TAP)...`
4. `TAP parsed counts: tests=19 pass=19 fail=0 skipped=0 cancelled=0 todo=0`，且 `CHECKPOINT 4/4 PASS: tests=19 pass=19 fail=0 skipped=0 cancelled=0 todo=0 requiredTests=19 on native Windows`，退出码 0。缺文件（5 个测试文件、根目录入口、安装/卸载器、Skill 参考）、TAP 摘要缺失、计数不符、跳过、失败、取消、todo 或必测测试名未通过都会打印 `FAIL:` 并以非零退出码结束。

原生测试覆盖：

| 文件 | 断言点 |
| --- | --- |
| `clients/native.test.js` | 真实 `.cmd` npm 模板识别与不安全脚本拒绝；`findCLI`/`executable`；真实子进程经 npm 脚本转交 node，中文/空格/`&`/`|`/`;`/`%PATH%`/引号/空参数 argv 与 UTF-8 stdin；原生 `node.exe` 子进程的 argv、cwd、env、stdin |
| `clients/install.test.js` | 真实 PowerShell 安装器：stdout 按 UTF-8 解码且不含 U+FFFD、末行精确等于安装后的命令绝对路径并存在于磁盘、写入 `.cmd`/`.mjs`/`.ps1`/manifest、Codex 与 `.claude` Skill 目录联接、重复安装幂等、已有入口/非联接 Skill 目录冲突预检且不落盘、不覆盖用户原有 skylore 入口；安装后的 `.cmd` 与 `.ps1` 入口在独立 `--home --fixture --headless` 下完成 `connections`、`connections --details`、`open` 中文空格及含 `&` 路径（后续 `lead`/`wait`/`receipt`/`read`/`restart` 均传 `open` 返回的 `projectId`，仅 `open` 传目录路径）、`status` 两次同 instanceId、PowerShell 管道 stdin 的中文 JSON `lead`、`wait` 到 `delivery_ready`（review/delivery 步骤成功）、`receipt`、`restart` 后结果与 attempts 保持、`quit` 后后台进程退出、错误命令 JSON 与退出码；卸载器 JSON 按 UTF-8 解码、`installDir` 与 `removed` 中的中文/空格路径回读一致，只删已核对内容/目标的条目与联接、保留用户目录与旧入口、修改条目时冲突失败不删除 |
| `installation/static.test.js` | 6 项跨主机静态/模拟检查（见上节），在原生 Windows 上同样运行且不得跳过 |
| `installation/native.test.js` | 根目录 `skylore.cmd`/`skylore.ps1` 源码入口：隔离 `--home --fixture --headless` 下完成 `connections`、`--details`、`open` 中文空格与含 `&` 路径（后续 `lead`/`wait`/`receipt` 均传 `open` 返回的 `projectId`，仅 `open` 传目录路径）、同实例 `status`、PowerShell 管道中文 JSON `lead`、`wait` 到 `delivery_ready`、`receipt`、第二个项目隔离、`quit` 后后台退出、错误命令 JSON 与退出码；PATH 无 `node.exe` 时两个源码入口以 127 退出并在标准错误说明；安装器在 PATH 无 `node.exe` 时于写入前非零失败且不创建安装目录或 Skill 联接；缺少 `core/l0/cli.mjs` 与缺少 `core/skills/skylore` 时分别输出 `Skylore install: missing ...` 且在写入前失败；安装器 stdout 按 UTF-8 解码且不含 U+FFFD、末行精确等于命令绝对路径并存在于磁盘；安装目录含中文空格且已有无关文件时安装成功，卸载 JSON `installDir`/`removed` 中的中文路径回读一致，只删除清单内已核对条目与联接、保留 `keep.txt`、原有 `skylore` 入口和安装目录（非空保留）；篡改清单格式时卸载失败闭合，无清单时卸载报错 |

## 3. 结果与未覆盖

- macOS 宿主实际执行记录：`results-macos-2026-12-17-r3.txt`（本轮关联整改后重跑：模拟/静态 12 通过、7 原生跳过；修正 `clients/install.test.js` 与 `installation/native.test.js` 的后续项目命令改用 `open` 返回的 `projectId`，测试名称/数量与 `verify.ps1` 未变；另含 `node --check`、ASCII 检查、`verify.ps1` 静态一致性与 `git diff --check`）；上一轮 `results-macos-2026-12-17-r2.txt` 与首轮 `results-macos-2026-12-17.txt` 保留。
- 交付文件 SHA-256：`manifest.sha256`（15 个源码/文档/测试/验证入口文件；由静态测试逐项核对）。
- 原生 Windows：**待实测**（本交付环境无 Windows 主机；`clients/native.test.js`、`clients/install.test.js`、`installation/native.test.js` 在 macOS 显示 skipped；`verify.ps1` 只做 ASCII、结构与必测名静态检查，未在 Windows PowerShell 5.1 中执行）。安装器/卸载器的无 BOM UTF-8 输出与父 PowerShell 捕获约定已在文档和静态断言中统一，原生断言已改为检查无 U+FFFD 并精确比较/回读 UTF-8 路径，仍需在真机验证。
- 未在本机验证：真实客户端安装包（Claude/Codex/DeepSeek Harness/Kimi）登录与模型线路、非标准 npm/cmd-shim 命令脚本、`.bat`/`.ps1` 客户端脚本（设计上不列为入口）、非 NTFS 文件系统（Junction 需 NTFS）、域账户/漫游配置、安全软件拦截 PowerShell/CIM。
- 不涉及：OS-04、Linux、WSL、跨机协同、新增托盘；不操作现役 Core、T01、真实安装或运行实例；不发布、不推送。
