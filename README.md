# Skylore

**[中文使用指南](USER_GUIDE.md)** · [第一次发任务](USER_GUIDE.md#跑通第一项任务) · [看板与会话](USER_GUIDE.md#读懂看板) · [排查问题](USER_GUIDE.md#排查问题)

当前测试版为 [1.0.0-beta.5](https://github.com/skylore-zroy/skylore/tree/beta)。支持 Windows x64 和 Apple Silicon Mac。此仓库的默认分支提供使用说明，程序和插件放在 [beta 分支](https://github.com/skylore-zroy/skylore/tree/beta)。

## 首次安装

安装 Git，在终端执行以下命令。请保留克隆的目录，以后从这里更新。GitHub 的 Download ZIP 不包含用于更新的 Git 记录。

```sh
git clone --branch beta https://github.com/skylore-zroy/skylore.git
cd skylore
```

| 系统 | 首次安装 | 以后启动 |
| --- | --- | --- |
| Windows x64 | 双击 `Install.cmd` | 双击 `Start.cmd` |
| macOS arm64 | 打开 `Install.command` | 打开 `Start.command` |

安装仅需执行一次。请确认来源，保留系统安全防护。第三方 AI 客户端需要单独安装和配置。

## 已安装 Git 版

在原克隆目录中执行以下命令，再重新打开 Start。

```sh
git branch --show-current
git pull --ff-only
```

如果第一条显示 `main`，请先用 `git fetch origin` 和 `git switch beta` 切换到程序分支，再拉取。已安装在 beta 分支的用户不必重新安装。首次切换到 Git 版的用户需要先运行 Install。

项目和会话数据保留在用户目录。请勿将个人资料放入发行仓库。若拉取失败，请先保留本地修改，勿强制覆盖。更多说明见[更新和回退](https://github.com/skylore-zroy/skylore/blob/beta/README.md#更新)。

## 本次更新

- 统一看板入口，改进后台服务版本交接和面板脚本检查。
- 支持任务归档与恢复，团队任务流过滤历史任务。
- 改进 Windows 私有数据目录的创建与检查。

旧安装包用户如需通过 Git 更新，请按上方步骤克隆并安装一次。运行中的会话无需强制关闭。若看板仍显示旧版，请关闭旧看板，等待后台空闲退出后从 Start 重新打开。
