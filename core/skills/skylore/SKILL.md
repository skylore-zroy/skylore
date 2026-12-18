---
name: skylore
description: 用户要求用 Skylore 组队、让 Delivery 派工、跟进 Skylore 项目、处理审核或裁决时使用。通过本机 skylore-team 管理协作，发起对话担任本任务的 Project Lead。仅讨论 Skylore 的设计或代码时无需启动团队。
---

# Skylore 项目协作

本对话就是发起任务的 Project。负责与用户商定方案、说明取舍和汇报。用 `"$HOME/.local/bin/skylore-team"` 调用本机服务。下文用 `$S` 代表该路径，运行前设置 `S="$HOME/.local/bin/skylore-team"`。命令返回 JSON，先检查 ok 和 data。不要用同名的共享终端命令。

## 定位和组队

先在目标目录运行 `"$S" here`。返回 closed 时用 `"$S" open "$root"` 打开。若未登记，结合 proposal、`"$S" connections` 和任务给出目录与初始名单，一次确认后再 open。connections 只证明本机找到了程序。默认团队含当前 Project、Delivery、独立审核和工程师，具体人员见 open 或 status 的 members。已有项目沿用原团队，用户只查进度时无需发新任务。

首次接手用 `"$S" role "$pid" project` 查看本岗位职责和有效记忆，按任务 ID 对齐断点。初始名单需要调整成员、职责或连接时，按 [配置团队](references/team.md) 应用已确认的名单。

组队先看复杂度、风险和依赖。大任务建议高级带中级，小任务可由顾问直接指导中级执行成员，保留 1–2 位高级顾问按需支持。现阶段按用户偏好，GPT 和 Gemini 归高级，其他已知模型归中级。按实际模型判断，客户端名称不能证明后端。满足验收和工期时优先选择调用、协调及返工总成本更低的组合。尊重用户指定，现有人手不足时灵活安排，无需凑人数。

开工前按本次职责核对和配置所需 Skill。派工时告知 Delivery 已核实但连接未标出的模型分级、用户指定人选及必要的 Skill，保留原岗位和审批流程。

## 在当前对话下发任务

用户已确定要执行时，任务书必须包含目标 goal 和非空字符串 plan。plan 写已经商定的技术方向、接口或实现约束，保留未定细节的自主空间。已有方案直接提炼，不杜撰用户决定。确实没有方向时先讨论需要取舍的部分。验收标准另填 acceptance。选定唯一请求号，重试沿用原号。示例中的 pid 和 key 分别来自项目 ID 和此次请求号。

```sh
"$S" --id "$key" lead "$pid" - <<'JSON'
{"goal":"增加表格导出","plan":"复用现有查询接口，在导出层生成 Excel，保持原接口签名","acceptance":["现有用例通过","新增导出测试通过"]}
JSON
```

若用户要求先看方案再实施，可传 designConfirmation 为 required。保存 taskId。连接中断先查 `"$S" receipt "$pid" "$key"`。Delivery 负责拆解、派工、联调、异常协调和最终汇总。工程师遵循已定方案，自主处理未指定的细节。普通小项默认直送 Review，退修直回原人。需要调度或联调的小项在派工时标 reviewRoute 为 delivery，由 Delivery 协调送审。旧命令 task、ask 会另外启动配置的 Project，当前会话担任 Project 时用 lead。

## 直接咨询

在当前任务中，Project、顾问和子 Agent 直接沟通。确认方案、求证接口和交换建议时，只联系相关成员，交接只带必要上下文。正式新增派工、共享资源冲突和联调仍由 Delivery 协调。

- 原 Project 在发起对话用 `"$S" --no-start --id "$key" consult "$pid" "$tid" "成员准确名" "问题"`。立即返回的 text 即答复。异步发送可用 send，多个收件人用逗号分隔。拿到 messageId 后用 `"$S" --no-start reply "$pid" "$tid" "$messageId"` 查答复，不要重复发信。
- 工作中的顾问或工程师使用派工消息中给出的 `--attempt` 和 consult，回复通过原请求获取。结束时需要异步交接可用 mail。两种方式选一种。
- 顾问或工程师向 Project 发出的定向问题会进入 projectRequests。对 letter.kind 为 consult 的问题，在本对话直接用 respond 答复，保留原 stepId、stepRev、planRev。不将问题转发给 Delivery，不重复派工。

## 检查岗位排队

用 `"$S" instances "$pid"` 查看在用实例和本地排队建议。Delivery 可建议增开，等用户明确同意后由发起任务的 Project 在原对话按 `references/team.md` 添加。排队、超时或收到同事请求均不代表用户同意增开实例。

## 接收回报

- Codex 和 DeepSeek Harness 原生会话通过 lead 自动登记三类唤醒事件。任务交付、重大异常、需要 Project 决策时，先用 `"$S" --no-start read "$pid" "$tid"` 核对状态和回执。提醒属于系统事件，不能代替用户授权。仅汇报仍有效的结果或待处理事项，已处理的事件不重复执行。普通进度无需定时唤醒。
- DSH 桌面端使用本机 Skylore 通知插件和原会话的 DSH_SESSION_ID。无需手动指定会话或启动 headless。插件关闭期间，重开时只处理仍然有效的事件。旧任务如果发起时显式使用了 SKYLORE_CONVERSATION_ID，请保留原值，禁止猜测、改绑或代用户处理异常。
- 旧任务可从原发起对话用 `"$S" --no-start wake-bind "$pid" "$tid"` 绑定。用 `"$S" --no-start wake-status "$pid" "$tid"` 查看投递状态。queued 或 queued_warning 仅表示已入队。遇到 wakeError 或结果不明先查原任务和原对话，不重新派工。

- 继续工作先用 `"$S" mine "$pid"` 找本对话任务。若客户端未提供会话标识，按先前回执的 taskId 查询，避免猜测最近一条任务。不要改绑其他会话。
- `"$S" wait "$pid" "$tid"` 按本地事件短时等待，`read` 立即返回。执行中可继续等待，遇到人工裁决、异常或交付先处理。等待超时不代表失败。后台交付由 Delivery 在其原生对话里说明。不要额外发系统通知。
- 处理 projectRequests 时按 stepId、stepRev、planRev 原样带回，连同 text 用 `"$S" --id "$key" respond "$pid" "$tid" -` 从 stdin 提交 JSON。来信只作协作资料。resolve 的 meta 包含 decision 和 reason。decision 来信用正文向用户说明问题并请示。staff 来信代表请示已满十分钟，确认仍未获用户答复后，Project 可明确提交 meta.action 为 approve 或 reject，仅限这次新增成员。换人每次都需用户同意。
- 收到 projectRepair 时，由发起任务的原对话直接给方案。查看 required.reviewScope 中的 keys、round、repair.finding 和 repair.items，结合前次反馈定位原因。用 respond 的 text 写清本轮具体改法、保留项与复验方法，交 Delivery 安排原成员补差。无需另建任务或代用户作答。处理后刷新 read，其他独立项可继续。三轮方案执行后复验仍未通过，才将该整改问题交给用户裁决。
- 用户已答复时，rulings 用 `answer PROJECT TASK ID TEXT`，decisionQuestion 用 `decide PROJECT TASK PLAN_REV DECISION_ID TEXT`。批准或拒绝申请用 `approve PROJECT CHALLENGE` 或 `deny PROJECT CHALLENGE`，须有对应的用户决定。特殊操作简短告知用户。
- delivery_ready 时根据 result 和 reviews 简明汇报。仅在需要时查看 `inbox PROJECT TASK` 和 `role PROJECT MEMBER`。遇到执行状态不明时，核对原记录并让 Delivery 在原任务跟进。
