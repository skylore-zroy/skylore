'use strict'
// Durable, per-recipient messages. They use the same execution queue, sessions
// and ledger as ordinary work. Neither observation nor reading creates a turn.
const {get,one,need,position,id,digest,event,evidence,binding,str}=require('../v2/common')
const flow=()=>require('../v2/flow')
const mail=require('./mail'),consent=require('./consent'),staff=require('./staff')
const kinds={planner:'l2Delivery',worker:'l2Worker',advisor:'l2Advisor',agent:'l2Project',review:'l2Review'}
const active=t=>t.l2===true&&!['delivery_ready','delivered','answered','terminated','cancelled'].includes(t.phase)
function send(ctx,t,{key,from,to,type,text,source,staffId,returnReceipt=false}){
  const {p,b}=ctx
  need(active(t)&&!!t.briefId,'NO_ACTIVE_PLAN')
  const messageId=digest(['l2',t.taskId,key])
  const prev=b.steps.find(s=>s.taskId===t.taskId&&s.l2Mail?.id===messageId)
  if(prev)return prev
  const m=get(p,to)
  need(t.roster.some(r=>r.id===to&&r.rev===binding(p,m)),'BINDING_CHANGED')
  const s=flow().insert(ctx,t,kinds[position(p,m)],'处理项目来信',[],to)
  s.resources={writes:[],environments:[]}
  s.l2Mail={id:messageId,from,type,sourceId:source?.stepId,attemptId:source?.activeAttemptId,sourceRev:source?.stepRev,staffId}
  if(returnReceipt)s.l2Mail.returnReceipt=true
  if(type==='consult'&&to===p.leaderId&&from!=='user'&&from!==to&&source)
    s.l2Mail.projectQuestion=true
  mail.record(ctx,t,{id:messageId,from,to,kind:type==='staff'?'request':type,text,stepId:s.stepId})
  return s
}
function packet(ctx,t,s){
  const msg=mail.inbox(ctx,t,s.ownerId,s.l2Mail.id).find(x=>x.stepId===s.stepId)
  need(msg&&!msg.readAt,'STALE_MAIL')
  const source=ctx.b.steps.find(w=>w.taskId===t.taskId&&w.stepId===s.l2Mail.sourceId)
  return {id:msg.id,kind:s.l2Mail.type,from:msg.from==='user'?'user':get(ctx.p,msg.from).name,text:msg.text,
    ...(s.l2Mail.projectQuestion?{projectQuestion:true}:{}),
    ...(s.l2Mail.staffId?{request:staff.history(ctx,t).find(r=>r.id===s.l2Mail.staffId)}:{}),
    ...(source?{related:{key:source.key,stepId:source.stepId,owner:get(ctx.p,source.ownerId).name,
      state:source.state,accessToResult:!!source.evidenceId,attemptId:source.activeAttemptId}}:{})}
}
function note(ctx,t,s,key,operation,text){
  return mail.note(ctx,t,{id:key,operation,stepId:s.stepId,text:text.slice(0,380)})
}
function alert(ctx,t,s,a,reason){
  if(!active(t)||s.l2Mail||!t.briefId||t.paused||s.pauseAfterCheck||s.control?.status==='requested')return
  const key='alert/'+(a?.attemptId||s.stepId+'/'+s.stepRev)
  const mid=ctx.p.plannerId
  const target=mid===s.ownerId?ctx.p.leaderId:mid
  const text=get(ctx.p,s.ownerId).name+' · '+(s.key||s.kind)+' · '+reason
  if(!ctx.b.l2Notes?.some(n=>n.id===key))note(ctx,t,s,key,'alert',text)
  if(target===s.ownerId||!t.roster.some(r=>r.id===target&&r.rev===binding(ctx.p,get(ctx.p,target))))return
  return send(ctx,t,{key,from:s.ownerId,to:target,type:target===mid?'alert':'decision',text,source:s})
}
function stalled(ctx,t,s){
  if(!active(t)||!consent.canMove(s)||s.mode!=='work')return
  const conflicted=ctx.b.steps.find(x=>x!==s&&x.ownerId===s.ownerId&&flow().active(x)&&
    (x.state==='reconciling'||ctx.b.attempts.find(a=>a.attemptId===x.activeAttemptId)?.l2Pending))
  if(!conflicted)return
  return alert(ctx,t,s,null,'当前成员有待核查的工作。可安排独立工作或提出换人申请。')
}
function transport(ctx,t,s,a){
  if(!active(t)||s.l2Mail||s.pauseAfterCheck||t.paused)return
  if(s.state==='failed'&&s.kind==='work'&&s.mode==='work'&&a.reconciliation?.terminated&&
    ['none','cleared'].includes(a.reconciliation.effects)&&!ctx.b.issues?.some(q=>q.attemptId===a.attemptId)){
    const proof=one(ctx.b.evidence,'evidenceId',a.reconciliation.impactRefs[0])
    const text=a.incompleteResponse?.messageId&&ctx.b.messages.find(x=>x.messageId===a.incompleteResponse.messageId)?.text
    if(s.l2RecoveryAttempted)return escalate(ctx,t,s,a,'原会话恢复失败。请用户裁决，保留本步已完成内容。')
    const report=require('../v2/issues').report(ctx,t,s,a,text||'仅有停止与影响核查记录，不能据此推断已完成的工作。',
      {reason:'连接异常，已核查原执行结束。'+(a.reason||''),remaining:s.continuation?.remaining||'依据原派工和现场核查，仅接续未完成的部分，保留此前成果。'},
      {...a.reconciliation,evidence:proof.body})
    report.outage=true
    return report
  }
  if(s.l2RecoveryAttempted)return escalate(ctx,t,s,a,'原会话无法确认恢复，等待裁决。执行状态不明，切勿重复执行。')
  return alert(ctx,t,s,a,'执行状态待核实，保留当前成果，不重投。'+(a.reason||''))
}
function escalate(ctx,t,w,a,text){
  const key='project/'+a.attemptId
  if(!ctx.b.l2Notes?.some(n=>n.id===key))note(ctx,t,w,key,'escalation','Delivery 已上报 Project · '+text)
  return send(ctx,t,{key,from:ctx.p.plannerId,to:ctx.p.leaderId,type:'decision',text,source:w})
}
function staffing(ctx,t,proposal){
  const row=staff.propose(ctx,t,proposal)
  if(row.status==='pending'&&!row.askedAt)
    send(ctx,t,{key:'consult-project/'+row.id,from:row.from,to:ctx.p.leaderId,type:'decision',
      text:'请向用户说明增员需求并请示。'+row.name+' · '+row.role+' · '+row.reason+
        (row.assessment?' · '+row.assessment.summary:''),staffId:row.id})
  return row
}
function after(ctx,t,s,a,result){
  const {p,b}=ctx
  if(!active(t)||!t.briefId)return
  if(s.kind==='work'&&s.state==='blocked'&&!s.issueId)alert(ctx,t,s,a,s.blockedReason||'执行受阻')
  if(s.kind==='work'&&result.meta?.mail&&!s.issueId&&s.state!=='blocked'){
    const x=result.meta.mail,to=one(p.members,'name',x.to)
    // Optional handoffs have the same capacity as the project mailbox.
    // A malformed attachment must not roll back a verified work result.
    const key='mail/'+a.attemptId
    if(typeof x.text!=='string'||!x.text.trim()||x.text.includes('\0')||x.text.length>mail.TEXT){
      const saved=typeof x.text==='string'&&x.text.length>mail.TEXT&&!x.text.includes('\0')&&
        evidence(b,t.taskId,s.stepId,a.attemptId,x.text,'undelivered_mail')
      if(saved)a.undeliveredMail={evidenceId:saved.evidenceId,recipientId:to.id}
      note(ctx,t,s,key,'mail.invalid',saved?'交接信超过信箱容量，原文已保留，需拆分后另发。':'交接信内容无效，未投递。工作结果已保留。')
    }else send(ctx,t,{key,from:s.ownerId,to:to.id,type:'consult',text:x.text,source:s})
  }
  if(s.kind==='coordinate'){
    const q=b.issues.find(x=>x.coordinateStepId===s.stepId)
    if(q?.state==='escalated')send(ctx,t,{key:'escalated/'+s.stepId,from:s.ownerId,to:p.leaderId,type:'decision',
      text:'Delivery 需要裁决。'+result.text.slice(0,2000),source:one(b.steps,'stepId',q.stepId)})
  }
  if(s.ownerId===p.plannerId&&result.meta?.staff)staffing(ctx,t,{...result.meta.staff,from:s.ownerId})
}
function complete(ctx,t,s,a,{text,meta={}}){
  const {p,b}=ctx,x=s.l2Mail
  need(s.ownerId===get(p,s.ownerId).id&&s.activeAttemptId===a.attemptId&&s.planRev===t.planRev,'STALE_REVISION')
  const w=b.steps.find(w=>w.taskId===t.taskId&&w.stepId===x.sourceId)
  const e=evidence(b,t.taskId,s.stepId,a.attemptId,text)
  s.resultHash=e.sha256;s.evidenceId=a.resultRef=e.evidenceId;s.resultContractRev=t.contractRev
  mail.ack(ctx,t,s.ownerId,[x.id])
  flow().transition(b,s,'succeeded')
  if(x.type==='staff'){
    need(s.ownerId===p.leaderId,'NOT_AUTHORIZED')
    const live=staff.pending(ctx,t).some(r=>r.id===x.staffId&&r.userAnsweredAt==null)
    if(live&&['approve','reject'].includes(meta.action))staff.decide(ctx,t,{id:x.staffId,approve:meta.action==='approve'},s.ownerId)
  }else if(x.type==='alert'&&s.ownerId===p.plannerId){
    if(meta.staff)staffing(ctx,t,{...meta.staff,from:s.ownerId})
    if(meta.action==='escalate')send(ctx,t,{key:'escalate/'+x.id,from:s.ownerId,to:p.leaderId,
      type:'decision',text:text.slice(0,2000),source:w})
    if(meta.action==='transfer'&&w&&w.stepRev===x.sourceRev&&consent.canMove(w)){
      const next=p.members.find(m=>m.name===meta.to&&position(p,m)==='worker'&&m.id!==w.ownerId)
      if(next&&t.roster.some(r=>r.id===next.id&&r.rev===binding(p,next)))
        consent.propose(ctx,t,{type:'queue',stepId:w.stepId,from:w.ownerId,to:next.id,reason:text.slice(0,320)})
    }
    note(ctx,t,s,'diagnosis/'+x.id,'diagnosis','Delivery · '+text.slice(0,320))
  }else if(x.type==='consult'&&x.from!=='user'&&!x.returnReceipt&&active(t)){
    send(ctx,t,{key:'reply/'+x.id,from:s.ownerId,to:x.from,type:'reply',text:text.slice(0,4000),source:w})
  }else if(x.type==='decision'){
    const proposal=x.staffId?staff.pending(ctx,t).find(r=>r.id===x.staffId):
      meta.staff?{...meta.staff,from:s.ownerId}:undefined
    const decisionId='project/'+x.id
    const check=proposal&&(x.staffId&&proposal.assessment||require('./roles').assess(p,proposal,t))
    const receipt=note(ctx,t,s,decisionId,'decision','Project 请示 · '+text.slice(0,proposal?112:235)+
      (proposal?' · 申请新增「'+proposal.name+'」。10 分钟未答复后由 Project 审批。'+check.summary:''))
    require('./ruling').ask(t,w,s,receipt)
    if(proposal)staff.propose(ctx,t,proposal,{decisionId,askedAt:receipt.at})
  }
  flow().refresh(b,t)
}
function due(ctx,t,at=Date.now()){
  if(!active(t)||t.paused||!t.briefId)return []
  return staff.pending(ctx,t).filter(r=>r.userAnsweredAt==null&&r.dueAt<=at&&!ctx.b.steps.some(s=>s.l2Mail?.type==='staff'&&s.l2Mail.staffId===r.id))
}
function escalateDue(ctx,t,at=Date.now()){
  return due(ctx,t,at).map(r=>send(ctx,t,{key:'staff/'+r.id,from:r.from,to:ctx.p.leaderId,type:'staff',
    text:'Project 请示满 10 分钟未获用户答复。请明确批准或拒绝本次新增。',staffId:r.id}))
}
module.exports={send,packet,after,alert,stalled,transport,complete,escalateDue,due,active,staffing}
