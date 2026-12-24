# Skylore 1.0.0-beta.1 · Windows x64 预览

首次安装请下载 **[Skylore-1.0.0-beta.1-windows-x64.zip](https://github.com/skylore-zroy/skylore/releases/download/v1.0.0-beta.1/Skylore-1.0.0-beta.1-windows-x64.zip)**。下方单独的可执行文件和签名供内置更新器使用。自动生成的 Source code 压缩包仅含本发布说明。

1. 完整解压到当前用户可写的本地目录。可在 PowerShell 用 `Get-FileHash .\Skylore-1.0.0-beta.1-windows-x64.zip` 和 SHA256SUMS 核对。
2. 双击 `Check.cmd`，确认三个 PASS。此自检使用临时目录，验证中文路径、信箱、去重、项目隔离和快照。
3. 双击 `Start.cmd`，在浏览器打开本地看板。首次启动的 local 项目为空。无需安装 Rust、Git 或 Node。
4. 在看板左上角点「更新」→「检查更新」。默认测试版通道。后续有新版本时，下载后会检查 Ed25519 签名并隔离自检。重新从原入口打开看板即可切换，保留原安装目录，可回退上一版。

包含团队任务流的成员过滤、分组背景开关、无限画布、工具栏和双皮肤。数据目录为 `%LOCALAPPDATA%\Skylore\v1`。检查更新仅访问 GitHub，不上传项目内容。

**验证范围**　此为首轮 Windows 实机验证包。已完成 x64 交叉构建、包完整性检查、macOS 回归与隔离更新测试。尚未完成 Windows 实机首启、管道权限、ConPTY 接管及 Claude / DSH 端到端验证。Windows 原生 Codex 会话暂不支持。未做 Windows Authenticode 签名。系统拦截时请先核对来源和校验值，不要关闭安全防护。

反馈时请提供操作系统版本、出错步骤及脱敏后的错误摘要。请勿粘贴信件、会话、完整日志、密钥或本地看板地址。
