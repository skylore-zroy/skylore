# 配置团队

在新项目中先用 open 的 members 对照已经确认的名单。Project 由当前对话担任，保留默认的 project 记录。为 Delivery、Review 和工程师分配连接时使用 connections 返回的 id 作为 providerId，并核对 sessions 的 providers。同一连接可以服务多个成员，每个成员独立使用自己的会话。

## 连接判断

- `connections` 保留原有 id、name 清单。`connections --details` 同时列出未发现的内置客户端。discovered 只说明本机找到了支持的程序入口。Windows 的原生程序与命令脚本由平台分别识别。
- configuration 为 model_configured 时有本地模型配置线索。login 为 unknown 时登录尚未核实。配置缺失、过期或无法识别时保留 unknown。DeepSeek Harness 的桌面与 headless 线路分别配置，不能从桌面可用推断后台可用。
- `connections --details PROJECT TASK` 只查已打开项目的指定任务。call 为 succeeded_for_task 时，至少有一次已派发、已确认的成功执行与当前成员、会话和路由版本相符。它只说明该任务当时调用成功。unverified 表示缺少匹配证据，不能据此断言已失效。fixture_only、fixture_succeeded 仅表示离线样例。不要为探测可用性擅自发任务、换会话或重试。
- PowerShell 源码入口可用 `& node.exe $Cli connections --details $ProjectId $TaskId` 和 `& node.exe $Cli sessions $ProjectId $MemberId`。安装后可改用 `& $S`。配置和调用证据都不能改变用户授权。

## 配置步骤

`"$S" --id "$key" rpc 操作名 - "$pid"` 从标准输入接收 JSON。每次不同的写入用不同请求号。全局模板操作省略最后的项目 ID。

- 修改岗位职责用 members.role。输入 memberId、expectedBindingRev（取成员的 bindingRev）和 role。
- 分配连接先用 `"$S" sessions "$pid" "$memberId"` 查看提供方和现有会话。sessions.preview 输入 memberId、expectedRouteRev（取 routeRev）、bindingRev、choice。为新成员新建会话时 choice 使用 `{"action":"create","contextMode":"fresh","providerId":"claude"}`，按实际提供方替换 claude。选已有会话用 `{"action":"select","sessionId":"所选会话 ID"}`。核对警告，sessions.commit 使用原输入加 previewHash。不要为查询进度切换会话。
- 若初次组队需多位工程师，可用 assess 预览职责。用全局 templates.list 查询已有模板，输入空对象。需要新模板时用 templates.save 提交 name、role 和可选的 rules，只写通用岗位约定。然后在项目内用 templates.instantiate 传 templateId、revision、providerId 和可选的 name、role、model。每次新增一名工程师。变更后的名单以 status 为准。
- 已开工的任务需要增员，用项目内 l2.staff 提交 taskId、name、role、reason 和可选的 providerId、model。跟进原任务的 projectRequests 和 decisions。增员和换人是两件事。
