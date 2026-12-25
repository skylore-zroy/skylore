# Skylore 1.0

本仓库提供 Skylore 的安装包、内置更新文件和使用说明。当前版本为 **1.0.0-beta.1**，供 Windows x64 试用。

**[下载 Windows x64 安装包](https://github.com/skylore-zroy/skylore/releases/download/v1.0.0-beta.1/Skylore-1.0.0-beta.1-windows-x64.zip)** · [发布说明](https://github.com/skylore-zroy/skylore/releases/tag/v1.0.0-beta.1) · [SHA256SUMS](https://github.com/skylore-zroy/skylore/releases/download/v1.0.0-beta.1/SHA256SUMS)

请直接下载上方 ZIP。GitHub 自动生成的 Source code 和 Code → Download ZIP 只有说明文档。Releases 中的独立 Windows x64 和 macOS arm64 程序及 .sig 签名供内置更新器使用。

## 首次运行

1. 用 PowerShell 运行 `Get-FileHash .\Skylore-1.0.0-beta.1-windows-x64.zip`，与上面的 SHA256SUMS 核对。此预览版未做 Windows Authenticode 签名，遇到系统拦截请保留安全防护。
2. 将整个 ZIP 解压到当前用户可写的本地文件夹，双击 `Check.cmd`。看到三项 PASS 后，双击 `Start.cmd` 打开本地看板。不要在压缩包内直接启动。
3. 初次打开的 local 项目为空。保留解压后的文件夹，数据位于 `%LOCALAPPDATA%\Skylore\v1`。

Skylore 核心使用 Rust，运行看板无需安装 Rust、Git 或 Node.js。DSH、Claude 等客户端需另行安装和配置，部分客户端或适配脚本可能依赖 Node.js。此预览包的 Windows 原生 Codex 会话暂未支持，Claude 和 DSH 的端到端接入仍待实机验证。自检通过仅代表本地基础功能通过。

## 更新

从看板打开「更新」，选择测试版通道并检查更新。只有更高版本的正式发布资产才会触发升级。同一版本号的不同构建不会互相覆盖。下载后会校验平台、版本和 Ed25519 签名，并在隔离目录自检。按提示重新从原入口打开看板。更新不会安装或升级第三方 AI 客户端。

## 排查 GitHub 连接

更新器通过 Windows 系统 curl.exe 匿名访问公开 Releases，无需私有仓库权限。检查版本和下载文件使用不同地址。在 PowerShell 分别运行以下命令可测试版本列表和小型签名文件的访问情况。

```powershell
& "$env:SystemRoot\System32\curl.exe" -q -fsSL --connect-timeout 10 --max-time 30 -A "Skylore-Updater/1" -o NUL -w "%{http_code}" "https://api.github.com/repos/skylore-zroy/skylore/releases?per_page=30"
& "$env:SystemRoot\System32\curl.exe" -q -fsSL --connect-timeout 10 --max-time 30 -A "Skylore-Updater/1" -o NUL -w "%{http_code}" "https://github.com/skylore-zroy/skylore/releases/download/v1.0.0-beta.1/skylore-windows-x64.exe.sig"
```

两项都返回 200，表示当前可以读取列表和签名。若没有新版，请核对通道和版本。若超时或返回 000，请检查终端网络、代理和下载重定向能否访问。若返回 403 或 429，请稍后重试并检查网络访问策略。不要关闭证书验证。下载大文件、验签和安装仍需分别成功。

反馈时请提供系统版本、Skylore 版本、失败步骤及脱敏后的错误信息。请勿公开项目内容、完整日志、会话、密钥或本地看板地址。
