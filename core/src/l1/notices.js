'use strict'
const {digest}=require('../v2/common')

// UI projections use a separate namespace. They have no recipients, prompt,
// or business message kind. Replaying the same source creates the same key.
const labels=new Map(Object.entries({
  intervention:'用户已直接介入该步骤',correction:'用户已补充纠正要求',
  retry:'确认上次未发出，已重试投递',cancel:'已撤销尚未发出的消息',
  assign:'已安排同一任务内的补差',fixed:'修复已提交，等待原报告人复验',
  verified:'复验结果已交回调度人',blocked:'补差遇阻，已通知调度人',
  escalate:'已提交需要决策的问题',decision:'决策已回到原任务',
  transferred:'已更换执行人，仅接续剩余工作',scope_changed:'本次调整涉及其他模块',
  session_changed:'后续工作已切换会话，原回合仍归原会话',
  writer_busy:'原会话被占用，已排队等待',turn_changed:'原回合已变化，纠正未改投',
  binding_changed:'会话绑定发生变化，已保留原信',plan_changed:'任务要求已更新，旧消息待核查',
  quiet:'暂时没有新进展，执行未中断',process_exited:'执行进程已退出，等待核查',
  delivery_unknown:'送达情况待核查，未自动重发',delivery_failed:'消息处理失败，需要排查'
}))

function specialNotices(projectId,taskId,history,signals=[]) {
  const output=new Map()
  function add(kind,sourceId,at,recipientId) {
    if (!labels.has(kind) || !sourceId || !Number.isFinite(at)) return
    const noticeId=digest([projectId,taskId,kind,sourceId])
    if (!output.has(noticeId)) output.set(noticeId,{noticeId,projectId,taskId,at,recipientId,
      kind:'system_notice',operation:kind,text:labels.get(kind)})
  }
  const messages=new Map(history.messages.filter(m=>m.taskId===taskId).map(m=>[m.messageId,m]))
  for (const m of messages.values()) if (m.kind==='correction') add('correction',m.messageId,m.createdAt)
  for (const d of history.deliveries) {
    if (d.taskId!==taskId || d.projectId!==projectId) continue
    for (const a of d.attempts.slice(1)) add('retry',a.attemptId,a.claimedAt,d.recipientId)
    if (d.status==='cancelled') add('cancel',d.deliveryId,d.updatedAt,d.recipientId)
    if (d.status==='unknown'||d.status==='failed')
      add('delivery_'+d.status,d.attempts.at(-1)?.attemptId||d.deliveryId,d.updatedAt,d.recipientId)
  }
  for (const issue of history.repairs) {
    if (issue.taskId!==taskId || issue.projectId!==projectId) continue
    for (const e of issue.history) add(e.kind,e.messageId,messages.get(e.messageId)?.createdAt,e.recipientId)
  }
  for(const signal of signals) {
    if(signal.projectId!==projectId || signal.taskId!==taskId) continue
    const kind=signal.reason||signal.kind
    add(kind,signal.eventId||signal.attemptId||signal.deliveryId,signal.at,signal.recipientId)
  }
  return [...output.values()].sort((a,b)=>a.at-b.at)
}
module.exports={specialNotices}
