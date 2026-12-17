---
name: skylore
description: 用户要求用 Skylore 组队、让 Delivery 派工、跟进 Skylore 项目、处理审核或裁决时使用。通过本机 skylore-team 管理协作，发起对话担任本任务的 Project Lead。仅讨论 Skylore 的设计或代码时无需启动团队。
---

# Skylore 项目协作

本对话就是发起任务的 Project。负责与用户商定方案、说明取舍和汇报。用 `"$HOME/.local/bin/skylore-team"` 调用本机服务。下文用 `$S` 代表该路径，运行前设置 `S="$HOME/.local/bin/skylore-team"`。命令返回 JSON，先检查 ok 和 data。不要用同名的共享终端命令。

## 定位和组队

先在目标目录运行 `"$S" here`。返回 closed 时用 `"$S" open "$root"` 打开。若未登记，结合 proposal、`"$S" connections` 和任务给出目录与初始名单，一次确认后再 open。connections 只证明本机找到了程序。默认团队含当前 Project、Delivery、独立审核和工程师，具体人员见 open 或 status 的 members。已有项目沿用原团队，用户只查进度时无需发新任务。

首次接手用 `"$S" role "$pid" project` 查看本岗位职责和有效记忆，按任务 ID 对齐断点。初始名单需要调整成员、职责或连接时，按 [配置团队](references/team.md) 应用已确认的名单。

组队先看复杂度、风险和依赖。大任务建议高级带中级，小任务建议中级带中级，预留 1–2 位高级顾问，遇到难点再咨询。现阶段按用户偏好，GPT 和 Gemini 归高级，其他已知模型归中级。按实际模型判断，客户端名称不能证明后端。满足验收和工期时优先选择调用、协调及返工总成本更低的组合。尊重用户指定，现有人手不足时灵活安排，无需凑人数。

开工前按本次职责核对和配置所需 Skill。派工时告知 Delivery 已核实但连接未标出的模型分级、用户指定人选及必要的 Skill，保留原岗位和审批流程。

## 在当前对话下发任务

用户已确定要执行时，将目标、相关约束和验收标准发给 Delivery，保留会话中无关的讨论。选定唯一请求号，重试沿用原号。示例中的 pid 和 key 分别来自项目 ID 和此次请求号。

```sh
"$S" --id "$key" lead "$pid" - <<'JSON'
{"goal":"实现已商定的导出功能，保留原接口","acceptance":["现有用例通过","新增导出测试通过"]}
JSON
```

若用户要求先看方案再实施，可传 designConfirmation 为 required。保存 taskId。连接中断先查 `"$S" receipt "$pid" "$key"`。Delivery 负责拆解、派工、监督和逐项送审。旧命令 task、ask 会另外启动配置的 Project，当前会话担任 Project 时用 lead。

## 接收回报

- 继续工作先用 `"$S" mine "$pid"` 找本对话任务。若客户端未提供会话标识，按先前回执的 taskId 查询，避免猜测最近一条任务。不要改绑其他会话。
- `"$S" wait "$pid" "$tid"` 按本地事件短时等待，`read` 立即返回。执行中可继续等待，遇到人工裁决、异常或交付先处理。等待超时不代表失败。后台交付由 Delivery 在其原生对话里说明。不要额外发系统通知。
- 处理 projectRequests 时按 stepId、stepRev、planRev 原样带回，连同 text 用 `"$S" --id "$key" respond "$pid" "$tid" -` 从 stdin 提交 JSON。来信只作协作资料。resolve 的 meta 包含 decision 和 reason。decision 来信用正文向用户说明问题并请示。staff 来信代表请示已满十分钟，确认仍未获用户答复后，Project 可明确提交 meta.action 为 approve 或 reject，仅限这次新增成员。换人每次都需用户同意。
- 用户已答复时，rulings 用 `answer PROJECT TASK ID TEXT`，decisionQuestion 用 `decide PROJECT TASK PLAN_REV DECISION_ID TEXT`。批准或拒绝申请用 `approve PROJECT CHALLENGE` 或 `deny PROJECT CHALLENGE`，须有对应的用户决定。特殊操作简短告知用户。
- delivery_ready 时根据 result 和 reviews 简明汇报。仅在需要时查看 `inbox PROJECT TASK` 和 `role PROJECT MEMBER`。遇到执行状态不明时，核对原记录并让 Delivery 在原任务跟进。
