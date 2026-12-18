# Skylore Core 与桌面看板

本分支收录 [Codex 与 DeepSeek Harness 看板源码和构建说明](core/api/README.md)。仅使用 Core 时可直接选择 [main](https://github.com/skylore-zroy/skylore/tree/main)。

在 macOS 本地组织多智能体开发。用户与当前对话商定目标，Delivery 负责派工与接续，成员可以直接协作，Review 按工作项核验结果。后台独立运行，关闭管理窗口后任务可以继续执行。

此仓库保存 Core 的独立源码快照，包括命令行、原生 Dock 宿主、会话适配、项目通信、调度、记忆和协作 Skill。旧版 VS Code 扩展、用户项目数据和编译产物均不随源码分发。

## 运行

开发环境使用 macOS 14 或更高版本、Node.js 24 和可用的 Swift 6 编译器与 macOS SDK。命令行和后端使用 Node.js 内置模块。在仓库根目录执行以下命令。

```sh
./skylore --help
./core/tools/l0/build-dock.sh
./skylore start
./skylore status
```

应用生成在 `构建/Skylore-L2.app`，引用当前源码目录与 Node 可执行文件。移动仓库或更换 Node 后需要重新构建。已有其他副本运行时，日常命令可能连接该副本。验证新副本时可用下方隔离方式。

### 并发和本机工具权限

同一个 Skylore 后台最多同时运行 16 个独立步骤。各项目共享这 16 个名额。同一实例、原生会话、重叠写入范围和共享环境仍按冲突关系排队。通过 `skylore status` 的 `maxConcurrent`、项目的 `inFlight` 和 `members[].access` 查看上限、占用和下次调用配置。

默认沿用客户端设置。在本机私有运行目录 `$SKYLORE_HOME`（默认 `~/.skylore/l2-development`）的 `execution.json` 写入 `{"defaultAccess":"full"}`，文件权限为 `0600`，可让本机 Skylore 调用的 Codex、Claude Code、DeepSeek Harness 和 Kimi 等支持该模式的客户端默认使用完全访问。此模式允许在当前系统账户权限范围内执行命令、读写项目外文件和联网，无逐次工具审批。仅在本人信任的本地环境开启。显式成员权限及项目 Codex 权限优先。删除设置文件或设为 `{"defaultAccess":"native"}` 可恢复客户端默认值。在任务空闲时重启后台使设置生效。客户端自身策略仍然有效。

既有绑定与历史回执保持原样。新执行记录中的 `access` 表示本次请求的权限，实际生效以客户端回执为准。增员、人员替换和异常回执核查继续独立处理。派工应保留已定方案中相关的要求、接口和验收条件。执行成员按有效方案开发，未指定的细节自行决定并完成自测，可直接咨询同事。普通工作包完成后由 Core 将版本和证据直接送给 Review。退修回原工程师，补差后再直送。需联调或跨成员调度时，Delivery 在派工的 jobs 数组中为对应项指定 `"reviewRoute":"delivery"`，由自己协调并送审。默认值为 `"direct"`。多项交付在各项通过后由 Delivery 判断是否联合审核，最后汇总交付。非阻塞建议单列，复审聚焦变更和受影响的依赖。

旧任务保留原送审路线。如需在暂停且无在途操作时升级，可在 `task.continue` 的 payload 中指定 `reviewViaDelivery` 数组，列出保留协调的小项键。其余尚未被领取的旧版普通送审环节转为直送。已有审核、已派发的执行和 Project 方案继续保留。

### 任务书和直接咨询

新建 `lead` 任务时，`goal` 写目标，`plan` 写已定技术方向。缺少 `plan` 或内容为空时返回 `PLAN_REQUIRED`。派工、执行、审核和交接共用这份方案，未指定的细节由执行人决定。旧任务可继续使用原记录。

```sh
skylore-team --id "$key" lead "$pid" - <<'JSON'
{"goal":"增加表格导出","plan":"复用查询接口，在导出层生成 Excel","acceptance":["保留筛选条件"]}
JSON
skylore-team --no-start --id "$questionKey" consult "$pid" "$tid" "技术顾问" "导出要保留哪些格式？"
```

`pid` 和 `tid` 分别是项目和任务 ID。新请求使用独立请求号，重试沿用原号。咨询时填实际成员名。若未即时返回答复，用 `skylore-team --no-start reply "$pid" "$tid" "$messageId"` 查询。工作中的顾问和子 Agent 可使用派工消息中的 `--attempt` 直接咨询同事或 Project。定向发给原 Project 的问题进入 `projectRequests`，由原对话用 `respond` 答复，无需 Delivery 转发。

### 原 Project 对话的事件提醒

在 Codex 或 DeepSeek Harness 桌面端执行 `skylore-team lead` 时，Core 核对发起者指纹，自动登记原会话。此前已发出的任务可回到发起对话运行 `skylore-team --no-start wake-bind PROJECT TASK`。查询投递记录用 `skylore-team --no-start wake-status PROJECT TASK`。其中 `provider` 标明接收端，`enabled` 只表示路由已登记，`latest` 列出回执。无标识的会话仍可按任务 ID 查询。

- 只有整项任务交付、重大异常或需要 Project 回应才触发。执行结果待核查、项目进程崩溃属于重大异常。成员向 Project 直接提问、需要制定整改方案、作出正式裁决、批准换人或增员时也会触发。
- 日常进度、单项通过或退修、普通来信、排队和自动重试不触发。监听本地事件不使用模型。原生会话真的开始处理提醒时会产生模型用量。
- 路由和投递记录分别保存在运行目录的 `project-wakes` 和 `project-wakes-dsh` 内，文件权限为 0600。项目里只保留原有指纹。唤醒正文只引用项目和任务 ID、事件类别及核实方法。收到后先读原任务，沿用用户已给的授权。
- macOS 上 DSH 使用 `DSH_SESSION_ID`，兼容原先以 `SKYLORE_CONVERSATION_ID` 传入的同一 `session-UUID`。桌面端需要单独的本地通知插件，可在仓库根目录运行 `node core/tools/l0/package-dsh-wake.mjs <新目录>` 生成。插件通过本机事件订阅核实状态，通过原生会话投递并保存回执，无需打开看板。重大异常和待 Project 决策用 `steer` 送到下一步，当前工具会继续执行。任务交付用 `followup` 排到下一轮。旧版 DSH 缺少 `steer` 时改为排队，投递结果不明时不会重复发送。DSH 关闭时等下次启动再核实有效事件。已删除、归档或不匹配的会话不会另建或改投。
- 后台通过本机 `codex queue --thread … --message … --resume` 请求继续原会话。需要支持该命令的 Codex CLI。原会话正在执行时消息可以排队。`queued` 代表客户端已接受，`queued_warning` 代表已入队但有警告，两者都不能证明模型已经回答。`unavailable`、`failed` 和 `unknown` 需要核对本机连接或原对话。对结果不明的投递不自动重发。后台重新启动会核对仍有效的未投递事件。

### 同一岗位使用多个实例

每个岗位默认一个实例。工程师或 Review 的实例共用成员身份和职责，各自有独立的会话和执行记录。切换过的历史会话不计入数量。主会话忙时，空闲实例可领取同一绑定下的另一项独立工作。审核结论按送审编号核对，重试和续做沿用原来的会话。新增实例不修改项目名单、派工方案或本机权限。

```sh
skylore instances PROJECT
skylore --id REQUEST instance-add PROJECT TASK MEMBER 2 --user-approved
```

用原 Project 对话在用户明确同意后执行第二条命令。MEMBER 填成员 ID 或唯一名称，2 是添加后的总数。重试沿用同一个请求号。命令只登记会话，首次接到工作才调用客户端。Codex 和 Claude Code 分别沿用各自的原生会话，DSH 保留现有 headless 调用方式。查询结果的 `members[].instances` 给出每个实例的编号、状态及当前任务和步骤，`instanceCapacity` 列出需要关注的岗位。

Delivery 使用本地排队记录。最近 15 分钟内有两个不同小项仅因同岗位会话忙各等满 120 秒，或单个小项仍在等且已满 300 秒时，在下一次正常调度时提示。每个岗位 15 分钟内最多提示一次。增开实例后重新统计。查询和统计不调用模型，不自动增开会话。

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

### 整改与升级

L2 按被明确退回的小项记录轮次。首次交付、传输重试、重复回执和受依赖影响的重验不消耗整改次数。Delivery 自检退回和 Review 退回都走同一条补差路径。一轮从派发补差开始，执行结果再次被退回才升级。

成员连续三轮补差仍未通过时，Project 收到该项的原派工、最新差额、历史摘要和证据引用。发起任务的原生对话通过 `read` 或 `wait` 取得 `projectRequests` 中的 `projectRepair`，用 `respond` 给出具体方案。请求保留到原对话接收，后台不会另开原对话的写入进程。使用已配置的独立 Project 时，调度器直接向它派发方案请求。

Delivery 按每轮方案安排原成员补差，通过后照常独立审核。等方案期间，无关小项继续运行。第三轮 Project 方案执行后复验仍未通过，任务才因整改次数进入等待用户裁决状态。工具审批、权限变更、掉线核查及换人沿用各自的处理路径。

旧版自动产生的单项三轮暂停，在项目进程重新加载且能验证原始退回依据时，由原对话接管。用户手动暂停及其他类型的决策保持原状。

### DeepSeek Harness 交接信回执

L2 成员的 `mail.text` 与项目信箱共用 16,000 字符容量。完成事务会保留正常工作结果。附信超出容量时，原文作为 `undelivered_mail` 保存，并在任务通知中标出未投递，后续只需补发交接信。

### DSH 回执兼容和补登记

工作回执先按标准 JSON 解析。如果末尾只有一个交接信控制块，且错误只出现在 `mail.text` 中未转义的 Windows 路径，Core 可保留路径的原始反斜杠和正文。收件人、审批、等待和其他调度字段不做容错。有效 JSON 保持原样，建议写路径时使用正斜杠或双反斜杠。

旧版 DSH 完成了任务却因长信报 `INVALID_INPUT`，或因上述路径报 `INVALID_CONTROL` 时，先核实进程结束、文件影响和任务归属。仅对仍待核查的原步骤发起 `attempt.reconcile`。得到用户明确同意后，使用 `approval.respond` 提交 `outcome: "dsh_completed"`、本机 `dshSession` 和核查依据 `evidence`。Core 从本机 DSH v4 单轮记录核对工作目录、时序、绑定会话、含岗位记忆的派工输入哈希和完整提示词，仅读取最终公开回复。校验通过后，原执行直接登记成果，按原计划投递附信和送审。校验不符时保持待核查。补登记不代表审核通过。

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
