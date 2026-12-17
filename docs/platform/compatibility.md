# 平台与读取兼容性

本文对应 `platform-delivery/skills/skylore-platform/SKILL.md` 和 `platform-delivery/skills/skylore-platform/references/T02.md`。从[交接矩阵](OS-08.md)区分实际运行、模拟与未测范围。以下路径相对 `platform-core/`。

## 一套业务逻辑，两种本机后端

| 环节 | macOS | 原生 Windows |
| --- | --- | --- |
| 源码入口 | `./skylore` 通过 Node 执行同目录下的 `core/l0/cli.mjs` | `.\skylore.ps1` 以参数数组调用 `node.exe`，`.\skylore.cmd` 沿用 cmd 引号规则。两者均按脚本位置定位同一 CLI |
| 启动 | 默认 `构建/Skylore-L2.app` 的 `--background --home`，`Engine.swift` 启动 `daemon.js --dock`。`--headless` 直接启动 daemon | 平台模块以当前 Node 启动 `src/l0/daemon.js`，透传共享环境，独立后台、隐藏窗口、关闭 shell，无需 Dock |
| 端点 | 私有 `control.sock`，长路径使用短私有临时目录，校验套接字类型、属主与权限 | `runtime.json` 的 `socket` 存放由 home 与 SID 推导的命名管道名。校验控制锁、实例号、PID 和进程创建时间 |
| 文件与锁 | 目录属主、私有权限、打开后身份核对，生命周期锁使用内核 `O_EXLOCK`，不删除锁文件 | 用户 ACL、属主、链接及重解析点检查，释放时确认锁仍属于同一持有者。目录同步只核对目录，断电持久性未实测 |
| 客户端 | 检查绝对路径、可执行位及原有用户工具目录。组长先退出且管道未关闭时仍能升级终止进程组 | 原生可执行文件及可识别的 npm 包装脚本。复杂脚本不经 shell 猜测执行。首次记录 PID 和创建时间，身份不确定或部分回收失败须报告 |

`core/src/platform/index.js` 按 `process.platform` 选择 `darwin` 或 `win32`。`windows/index.js` 转出 `adapter/index.js` 的默认平台对象，公共契约检查 13 个基础方法，Windows 另导出 `trackChild` 和 `findCLI`、`executable`、`spawnClient`。Windows 完整入口缺失时保留开发阶段的运行时回退，模块内部报错继续抛出。项目配置和运行记录不能指定要加载的代码。Windows 列为源码与模拟结论，真机验证见 [OS-07 Windows](OS-07-windows.md)。

1. 两端均优先用显式 `--home`，其次是 `SKYLORE_HOME`，默认取用户目录下的 `.skylore/l2-development`。该目录与项目内 `.skylore/` 职责不同。测试始终指定新 home、临时项目和 `--fixture`，不与日常运行目录混用。
2. `cli.mjs` 在 `launch.lock` 内复查在线状态和退出代次。`daemon.js` 持 `controller.lock`，端点监听就绪才发布私有记录。`Supervisor` 对每个项目管理独立 worker，按项目身份、执行权和 `workerEpoch` 校验请求。CLI 启动后台时移除发起对话的三个标识，原会话通过请求和成员绑定恢复。
3. 保留长度前缀的 v1 帧、实例校验、事件游标、命令号和回执。写出后失联或回执不匹配时保留命令号，先查 `receipt PROJECT_ID COMMAND_ID`。送达未知时不重新派工，既有成果沿用原证据和尝试关系。关闭管理窗口不等于退出后台。
4. 存储、工作区、知识、记忆及信箱保持原格式。隔离验证覆盖历史 v1 至 v4 读取、日志恢复、会话切换、中文空格路径、路径别名和同文件互斥。未进行真实项目迁移，也未验证把运行目录跨系统搬运。后台锁、端点及会话状态不得复制到另一实例。
5. `connections` 仍返回原有 id 和 name。`connections --details` 分开报告发现程序、模型配置线索与登录状态。仅对指定项目和任务、当前成员会话及路由上已派发并确认完成的尝试报告 `succeeded_for_task`。fixture 成功独立标记。没有从配置推断登录，未调用真实模型。沿用连接工具、用户授权与原生审批，成员可直接咨询和回复。

## T01 所需的只读字段

[读取契约三例](../../core/test/platform/contract/read.test.js)在本副本的临时项目上执行。`open` 使用目录，之后使用返回的 `projectId`，关联任务使用 `taskId`。未访问 T01 的插件、接口目录或在途会话。

| 读取入口 | 已核对的行为 |
| --- | --- |
| `status`、`rpc hello`、`rpc events.subscribe` | 实例及游标、项目根与修订、工作进程代次、成员和绑定、任务及尝试、暂停与待核实状态。换实例后重新读取快照 |
| `receipt`、`read`、`sessions`、`inbox` | 命令提交态、任务与投递标识、步骤及尝试状态、成员会话和路由版本、决定与审核。重启后按原标识查询 |
| `progress.read` | 经 `rpc task.command` 提交 v2 读取封装，外层 `--id` 与内层 `commandId` 相同，带当前 `projectId`、`viewId` 及 `payload`。可按 `taskId` 过滤，排除问答，不支持裸 `rpc progress.read` |
| `mine`、`l2.mine` | 按项目和发起对话共同过滤。`mine` 由 CLI 生成会话引用，缺少会话时返回 `task_id_required`。低层 `l2.mine` 要求有效 ref，跨项目引用不匹配 |
| `displayNo` | 项目内非询问任务占号，`ask` 不占号。`status` 只为带 caller 的任务展示正式编号，包括 ref 为空的 `lead`。匹配的 `mine` 条目也带编号。普通 `task` 摘要、`read` 和 `progress.read` 条目不能依赖此字段 |

精确封装及原始基线见 [OS-01](OS-01.md)，文件与窗口行为见 [OS-02](OS-02.md)，客户端回收见 [OS-05](OS-05-common.md)，权限、调度与恢复见 [OS-06](OS-06-macos.md)。Linux、WSL、跨机协同与新增托盘不在本次范围。
