# Skylore 任务看板 · DeepSeek Harness Web

本地包使用临时 Web 宿主。已验证 macOS、Node 24、DeepSeek Harness 0.2.2-rc.1。需要可信的 Skylore CLI 和已经运行的目标项目。不要将本包安装进个人配置。测试项目和 Core 均不随包分发。

解包后在 package 目录运行下列命令，替换 CLI 文件和工作区路径。可继续追加工作区目录。启动前确认这些路径都属于允许查看的本地项目。

~~~sh
node launch.mjs /absolute/path/to/l0/cli.mjs /absolute/path/to/workspace
~~~

1. 启动器优先使用 DSH_BIN、macOS 应用内置的 dsh、PATH 下的 dsh。通过临时 HOME、DSH_HOME 和 --patch 加载当前目录的插件，仅绑定 127.0.0.1 随机端口。Skylore 的只读 CLI 使用 SKYLORE_HOME 或原有默认运行时位置。
2. 在本机独立浏览器窗口打开终端给出的 file 链接。点“复制启动地址”，在新标签页地址栏粘贴并回车。宿主要求直接导航。一次性地址包含临时授权信息，请勿分享或留存在剪贴板历史中。若出现预览说明，点“继续”并关闭账号引导，无需登录或发送消息。
3. 在已有对话右上角点 Skylore，或展开右栏，在“开始”或“＋”中选择“Skylore 任务看板”。点编号切换任务，点成员查看对话。收起右栏暂停订阅。左侧导航保留独立总览。只有一个显式目录时自动定位，多个目录时按序号和短名选择。已关闭或未注册的目录显示不可用。可手动刷新。
4. 点“关闭看板”释放订阅。终端按 Ctrl+C 结束本次 Web 宿主并删除临时目录。关闭独立浏览器窗口。启动器不会启动或停止 Skylore 项目。

自行组合隔离 Host 时需提供 SKYLORE_BOARD_CLI 和 SKYLORE_BOARD_NODE 两个绝对路径，以及对应的 SKYLORE_HOME。可用 SKYLORE_BOARD_DIRS 指定绝对目录组成的 JSON 数组。省略时从 workspaceRegistry 取候选目录并手动选择。全局面板不借用会话身份。Host 需提供 connection.fetch 和 workspaceRegistry，客户端需提供 React、locale、layout、sidebar 和 slots。仅验证了 Web 临时加载和显式目录，未在 Electron 原生窗口或个人配置中安装。
