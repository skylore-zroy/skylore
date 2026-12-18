# Skylore 双端任务看板

本分支在同一份 Skylore Core 上提供 Codex 和 DeepSeek Harness 的只读看板源码。看板按项目与任务编号展示成员、派工、咨询、回复、审核和交接。查看或回放已有记录不会派发工作。

## 从源码构建

使用 macOS、Node.js 24 及以上版本和系统 zip。在仓库根目录执行以下命令。

```sh
node core/api/plugins/codex/build.mjs
node core/api/plugins/harness/build.mjs
```

构建结果分别写入 `core/api/dist/codex/` 和 `core/api/dist/harness/`。请按各自说明使用本机已安装的客户端和 Skylore 入口。构建过程会将共享数据模块复制到两端插件的 `data/` 目录。DSH 的独立桌面入口模板需要与构建后的 `bridge.mjs` 和 `data/` 放在同一目录。构建脚本不会修改个人客户端配置。分支提供源码和通用构建模板，未随附本机绑定或预装客户端。

| 位置 | 内容 |
| --- | --- |
| [Codex](plugins/codex/LOCAL.md) | 本地 MCP 服务、HTML 组件和隔离启动器 |
| [DeepSeek Harness](plugins/harness/bundle/README.md) | 客户端、宿主桥接与启动说明 |
| [DSH 桌面入口](plugins/harness/desktop/index.js) | 桌面多项目目录和选择记忆的宿主模板，需由部署端提供本地项目配置 |
| [架构视图](shared/board/architecture.mjs) | 顾问直连、预约审核、实时流转及历史回放 |
| [数据层](shared/data/index.mjs) | 任务读取、订阅和快照更新 |
| [类型](contract/board.d.ts) | 两端共用的展示字段 |

绿色标识正在执行，橙色虚线标识已预约审核。只有实际收到开工信号后才点亮审核人。点击成员可查看该任务的公开消息摘录。回放使用已有的交接记录，最多显示最近十次。

`contract/` 中的 JSON 是离线演示与接口样例。真实项目、会话、客户端绑定、用户设置、运行日志、截图与生成包均留在本地。
