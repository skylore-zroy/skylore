# Skylore · Git 发行版

支持 Apple Silicon macOS 和 Windows x64。请安装 Git，首次使用从官方仓库克隆。保留此目录，勿用 GitHub 的源代码压缩包替代克隆。

```sh
git clone --branch beta https://github.com/skylore-zroy/skylore.git
cd skylore
```

当前 Git 发行版在 `beta` 分支。已克隆默认分支的用户请先执行 `git switch beta`，确认目录内有 Install 和 Start 文件后再安装。

| 系统 | 首次安装一次 | 日常启动 |
| --- | --- | --- |
| Windows x64 | 双击 Install.cmd | 双击 Start.cmd |
| macOS arm64 | 打开 Install.command | 打开 Start.command |

请保留系统安全防护。如系统阻止运行，先联系维护者确认签名和来源。首次安装和重新安装需信任克隆来源。

## 更新

在克隆的目录打开终端执行以下命令，再从原 Start 入口重新打开。无需再次安装。

```sh
git pull --ff-only
```

使用默认快速前进配置且本地未改动时也可以直接 `git pull`。更新不需要私有仓库权限、编译器或 Skylore 更新命令。仓库只存放程序和发行资料，个人数据保留在原用户目录。不要在克隆内放项目、修改发行文件或存放密钥。旧版看板首次切换如提示等待，请关闭旧看板，等后台自然空闲后再开。已有会话不强制切换。

下载中断时先重试。若新文件验签或自检失败，启动器会尝试已校验的本机副本。发生 Git 冲突时先保存个人修改，勿强行覆盖。移动克隆后需重新运行 Install。可用 `git tag --list` 查看版本，再执行 `git switch --detach <发行标签>` 和 Start 临时回退。恢复时切回原分支并拉取。回退程序不会恢复旧数据，请遵循各版本的数据兼容说明。

## 客户端

独立看板内置于核心。需要 Codex 面板时，可将 MCP 服务配置为由 Node 启动安装目录下的 `bin/codex.mjs`。安装目录在 macOS 为 `~/.local/share/skylore-git`，Windows 为 `%LOCALAPPDATA%\Skylore\git`。切换后重新加载宿主。插件仅接受宿主提供的已绑定 Project 会话。DSH 扩展文件随版本提供，宿主未传递可信会话时不会打开项目。既有宿主的独立缓存、账号及配置不会被覆盖。
