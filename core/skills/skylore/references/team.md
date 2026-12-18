# 配置团队

在新项目中先用 open 的 members 对照已经确认的名单。Project 由当前对话担任，保留默认的 project 记录。为 Delivery、Review 和工程师分配连接时只使用 connections 检出的 providerId。同一连接可以服务多个成员，每个成员独立使用自己的会话。

`"$S" --id "$key" rpc 操作名 - "$pid"` 从标准输入接收 JSON。每次不同的写入用不同请求号。全局模板操作省略最后的项目 ID。

- 修改岗位职责用 members.role。输入 memberId、expectedBindingRev（取成员的 bindingRev）和 role。
- 分配连接先用 `"$S" sessions "$pid" "$memberId"` 查看提供方和现有会话。sessions.preview 输入 memberId、expectedRouteRev（取 routeRev）、bindingRev、choice。为新成员新建会话时 choice 使用 `{"action":"create","contextMode":"fresh","providerId":"claude"}`，按实际提供方替换 claude。选已有会话用 `{"action":"select","sessionId":"所选会话 ID"}`。核对警告，sessions.commit 使用原输入加 previewHash。不要为查询进度切换会话。
- 若初次组队需多位工程师，可用 assess 预览职责。用全局 templates.list 查询已有模板，输入空对象。需要新模板时用 templates.save 提交 name、role 和可选的 rules，只写通用岗位约定。然后在项目内用 templates.instantiate 传 templateId、revision、providerId 和可选的 name、role、model。每次新增一名工程师。变更后的名单以 status 为准。
- 已开工的任务需要增员，用项目内 l2.staff 提交 taskId、name、role、reason 和可选的 providerId、model。跟进原任务的 projectRequests 和 decisions。增员和换人是两件事。

## 增开岗位实例

先查 `"$S" instances "$pid"` 的成员 ID、当前实例数和排队建议。历史绑定不计入可并行实例。只有用户明确批准增加实例后，原 Project 对话才使用以下命令。指定该对话发起的任务、目标工程师或 Review 的成员 ID 和增加一个后的总数。重试沿用请求号，遇到数量变化先重新查询。

```sh
"$S" --id "$key" instance-add "$pid" "$tid" "$memberId" "$number" --user-approved
"$S" instances "$pid"
```

核对新实例和原绑定。无需重复派发原任务。新会话在首次领取独立工作时启动，换人或新增正式成员仍各走原有流程。
