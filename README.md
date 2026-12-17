# Skylore Core

在 macOS 本地组织多智能体开发。用户与当前对话商定目标，Delivery 负责派工与接续，成员可以直接协作，Review 按工作项核验结果。后台独立运行，关闭管理窗口后任务可以继续执行。

此仓库保存 Core 的独立源码快照，包括命令行、原生 Dock 宿主、会话适配、项目通信、调度、记忆和协作 Skill。双端可视化插件、旧版 VS Code 扩展、用户项目数据和编译产物均不随源码分发。

## 运行

开发环境使用 macOS 14 或更高版本、Node.js 24 和可用的 Swift 6 编译器与 macOS SDK。命令行和后端使用 Node.js 内置模块。在仓库根目录执行以下命令。

```sh
./skylore --help
./core/tools/l0/build-dock.sh
./skylore start
./skylore status
```

应用生成在 `构建/Skylore-L2.app`，引用当前源码目录与 Node 可执行文件。移动仓库或更换 Node 后需要重新构建。已有其他副本运行时，日常命令可能连接该副本。验证新副本时可用下方隔离方式。

### 隔离试跑

```sh
scratch=$(mktemp -d)
mkdir "$scratch/project"
./skylore --home "$scratch/home" --fixture --headless open "$scratch/project"
./skylore --home "$scratch/home" --fixture --headless status
./skylore --home "$scratch/home" --fixture --headless quit
```

此模式使用本地模拟连接。真实派工会调用成员已配置的客户端，可能消耗各自的模型额度。`./skylore connections` 只检测程序入口。DeepSeek Harness 的桌面与 headless 配置分别生效，使用前请确认后台选择了可用的模型线路。

### 接入原生对话

按需运行 `./core/tools/l0/install-entry.sh` 创建 `skylore-team` 命令和本机 Skill 链接。安装脚本遇到已有的不同入口会停止。打开目标开发目录，在原生对话中告知 Agent “用 Skylore 组建团队，按约定方案开发”。更多命令和回执处理见 [Skylore Skill](core/skills/skylore/SKILL.md)。

## 代码导航

| 目录 | 主要职责 |
| --- | --- |
| [core/l0](core/l0) 与 [core/src/l0](core/src/l0) | 本机进程、项目隔离、原生会话、命令行和 Dock |
| [core/src/l1](core/src/l1) | 消息投递、回执、去重、异常监测 |
| [core/src/l2](core/src/l2) 与 [core/src/v2](core/src/v2) | 任务拆分、依赖、恢复、送审、成员协作和长期记忆 |
| [core/skills/skylore](core/skills/skylore) | 从当前对话发起项目协作与追踪任务 |
| [core/protocol](core/protocol) 与 [core/test](core/test) | 通信契约和隔离测试 |

## 验证

从仓库根目录构建 Dock 后，可以运行完整的隔离回归。下面的测试包括真实 Dock 进程的启动与退出，模型传输使用测试数据。

```sh
cd core
SKYLORE_DOCK_E2E=1 L0_TEST_IDLE=1 node --test --test-concurrency=3 test/l0/*.test.js test/l0/*/*.test.js test/l1/*.test.js test/l2/*.test.js
```

## 维护约定

岗位和模型分级用于分工建议。Core 的改动保持 Agent 原有的工具、会话和用户授权，允许成员直接沟通。可视化缺失或掉线不能阻塞执行，也不能引入额外审批或强制汇报。

本地项目会在 `.skylore/` 下保存成员、任务、通信与记忆。提交时排除运行数据、账号凭据和本地构建产物。使用范围见 [许可说明](LICENSE.txt)。
