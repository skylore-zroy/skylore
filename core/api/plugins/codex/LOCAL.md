# Skylore 本地 Codex 看板 1.0.0

在 macOS 上解压整个 ZIP，保留 marketplace 下的隐藏目录 .agents 和同级启动器。在解压目录执行以下命令。把示例目录换成已打开的 Skylore 工作区绝对路径。

```sh
node run.mjs --workspace /absolute/path/to/workspace --text
node run.mjs --workspace /absolute/path/to/workspace
```

需要 PATH 下的 Node 24、Codex CLI 和已安装的 Skylore。默认 Skylore 入口为 `~/.local/bin/skylore-team`，也可由 `SKYLORE_CLI` 指向可信的 `l0/cli.mjs` 绝对路径。使用自定义运行目录时保留 `SKYLORE_HOME`。`CODEX_BIN` 可指定 Codex CLI 路径。图形入口另需 Chrome 和可解析的 playwright-core，可设置 `CHROME_BIN` 和 `PLAYWRIGHT_CORE`。不自动下载安装依赖。

启动器创建临时 HOME 和 CODEX_HOME，临时安装本包并通过 app-server 空线程直接读取所选项目。文字模式读一次退出。图形模式使用独立浏览器显示 Codex 返回的 MCP HTML 和结果，卡片内可切换任务、刷新、关闭和重开。关闭浏览器或在终端按 Ctrl+C 退出并清理。不会向个人 Codex 安装、启动项目或调用模型。仅在已有权限下使用已选工作区。

联验专用命令 `node run.mjs --fixture-workspace DIR RUNTIME` 要求两个绝对路径和已经运行的隔离 Skylore fixture。不要用于真实项目。

本机 Codex 将 MCP 进程的 cwd 设为安装缓存。启动器用返回的临时线程工作区核对选择，并在一次性 HOME 内写入仅供本次读取的绑定。单独安装 marketplace 不提供该绑定，工具会提示不可用。未验证 Codex 桌面内渲染、固定侧栏或会话跳转。离线保留快照，手动刷新恢复。没有后台订阅。
