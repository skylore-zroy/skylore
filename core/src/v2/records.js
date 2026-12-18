'use strict'
const {now,need,one,digest}=require('./common')
const lanes={agent:'project',planner:'delivery',worker:'agent',advisor:'agent',review:'review',user:'project'}
const lane=position=>lanes[position]||'unknown'
const compact=x=>JSON.parse(JSON.stringify(x))
const head=text=>String(text||'').slice(0,96)

// Projections of the authorized public board only. No credentials, private
// notes, native threads, unfinished stream fragments or account facts.
function capture(b,p){
  const rows=b.records??=[]
  const latest=new Map(rows.map(r=>[r.id,r]))
  const tasks=new Map(b.tasks.map(t=>[t.taskId,t]))
  const steps=new Map(b.steps.map(s=>[s.stepId,s]))
  function add(kind,sourceId,title,value,link={},origin){
    const id=kind+'/'+sourceId,prior=latest.get(id),body=compact(value)
    const sha256=kind==='asset'?value.sha256:digest(body)
    if(prior?.sha256===sha256)return
    const s=steps.get(link.stepId)
    const row=compact({id,kind,sourceId,seq:rows.length+1,revision:(prior?.revision||0)+1,
      replaces:prior?.seq,at:origin||now(),title:head(title),sha256,
      taskId:link.taskId,stepId:link.stepId,attemptId:link.attemptId,memberId:link.memberId||s?.ownerId,
      planRev:link.planRev||s?.planRev||tasks.get(link.taskId)?.planRev,
      body:kind==='asset'?undefined:body})
    rows.push(row);latest.set(id,row)
  }
  for(const x of p.members){
    const {id,name,alias,role,provider,template}=x
    add('member',id,alias||name,{id,name,alias,role,provider,template,position:require('../core').teamPosition(p,x)},{memberId:id})
  }
  for(const t of p.tasks||[])if(t.id)add('plan','legacy/'+t.id,t.title||t.name,
    {legacy:true,title:t.title||t.name,goal:t.goal,status:t.status},{taskId:t.id},t.createdAt)
  for(const t of b.tasks){
    const {taskId,planRev,contractRev,goal,phase,acceptance,prerequisites,paused,inboxId,question}=t
    add('plan',taskId,t.title,{taskId,planRev,contractRev,goal,phase,acceptance,prerequisites,paused,inboxId,question,
      ...require('./plan-history').requirements(t),planHistory:t.planHistory,hold:t.hold?.reason,submission:t.activeSubmissionId},t,latest.has('plan/'+taskId)?null:t.createdAt)
    for(const d of t.decisions)add('decision',d.decisionId,d.decision,d,{taskId,planRev:d.toPlanRev,memberId:d.by},d.at)
    for(const sub of t.submissions)add('decision',sub.submissionId,sub.verdict||'送审',sub,
      {taskId,planRev:sub.planRev,memberId:sub.reviewerId},sub.reviewedAt||sub.submittedAt)
  }
  for(const c of require('./guidance').snapshot(b))add('decision','correction/'+c.correctionId,'用户纠正',c,c)
  for(const s of b.steps){
    const {state,stepRev,dependsOn,blockers,evidenceId,resultHash,activeAttemptId,continuation,pausePending,awaitingRelease,resources}=s
    const a=b.attempts.find(x=>x.attemptId===activeAttemptId)
    add('log',s.stepId,s.title,{state,title:s.revisedAssignment||s.title,control:s.control,effectivePlanRev:s.effectivePlanRev,stepRev,dependsOn,blockers,evidenceId,resultHash,
      continuation,pausePending,awaitingRelease,resources,readyAt:s.readyAt,dispatchAt:a?.dispatchAt,startedAt:a?.startedAt,
      finishedAt:a?.finishedAt,reason:a?.reason||s.blockedReason,userWait:s.userWait,intervention:s.intervention,attemptId:activeAttemptId}, {...s,attemptId:activeAttemptId},s.changedAt||a?.finishedAt||s.createdAt)
  }
  for(const m of b.messages)if(m.sealed){
    const {messageId,taskId,stepId,attemptId,channel,senderId,recipientIds,text,deliveries,replacesMessageId,identityAtSend}=m
    add('mail',messageId,channel,{channel,senderId,recipientIds,text,deliveries,replacesMessageId,identityAtSend},
      {taskId,stepId,attemptId,memberId:senderId},deliveries?.[0]?.at||m.createdAt)
  }
  for(const e of b.evidence)add('asset',e.evidenceId,e.kind,{sha256:e.sha256},e,e.at)
  return rows
}
function page(ctx,x,open=false){
  const {b,p}=ctx,rows=b.records||capture(b,p)
  const meta=({body,...record})=>record
  if(open){
    const row=rows.find(r=>r.id===x.id&&r.revision===x.revision)
    need(row,'NOT_FOUND')
    let body=row.body
    if(row.kind==='asset'){
      const e=one(b.evidence,'evidenceId',row.sourceId)
      need(e.kind!=='tool','USE_EVIDENCE_OPEN')
      need(e.taskId===row.taskId&&e.stepId===row.stepId&&e.attemptId===row.attemptId,'EVIDENCE_CHANGED')
      body=e.body
    }
    need(digest(body)===row.sha256,'EVIDENCE_CHANGED')
    return {record:meta(row),body}
  }
  const {after=0,limit=100}=x
  need(Number.isSafeInteger(after)&&after>=0&&Number.isSafeInteger(limit)&&limit>0&&limit<=500,'INVALID_INPUT')
  const matches=rows.slice(after).filter(r=>['taskId','memberId','kind'].every(k=>x[k]==null||r[k]===x[k]))
  const items=matches.slice(0,limit).map(meta)
  return {items,cursor:items.at(-1)?.seq??after,more:matches.length>items.length}
}
function progress(view,x={}){
  const tasks=view.tasks.filter(t=>!x.taskId||t.taskId===x.taskId)
  need(!x.taskId||tasks.length,'NOT_FOUND')
  const items=tasks.map(t=>{
    const steps=view.steps.filter(s=>s.taskId===t.taskId).map(s=>{
      const reason=s.state==='terminated'?'terminated':s.control?.status==='requested'?'stopping':t.paused?'task_paused':s.pausePending||s.awaitingRelease?'paused':
        s.queue?.reason||s.blockers?.[0]?.code||s.state
      const next=({terminated:'已终止，保留已有成果',stopping:'已请求中断，等待核实',task_paused:'等待恢复任务',paused:'等待接续',needs_result:'等前置产物',waiting_decision:'等待裁决',
        ready:t.requiresResume?'等待恢复调度':'等待派发',binding_busy:'等待成员空闲',write_scope:'等待写入资源',
        environment_busy:'等待环境',reconciling:'核实送达及副作用',failed:'处理失败',succeeded:'已完成',
        running:'等待输出',starting:'等待执行信号',blocked:'处理阻塞'})[reason]||'未知'
      const attempt=view.attempts.find(a=>a.attemptId===s.activeAttemptId)
      const updatedAt=[s.changedAt,s.createdAt,attempt?.finishedAt,attempt?.lastActivityAt].filter(Boolean).sort().at(-1)
      return {stepId:s.stepId,ownerId:s.ownerId,title:s.title,state:s.state,reason,next,updatedAt}
    })
    return {taskId:t.taskId,title:t.title,phase:t.phase,planRev:t.planRev,updatedAt:[t.createdAt,t.controlAt,
      ...steps.map(s=>s.updatedAt)].filter(Boolean).sort().at(-1)||null,steps}
  })
  return {asOf:now(),items}
}
function stages(b,x){
  const groups=new Map()
  for(const a of b.attempts){
    const s=one(b.steps,'stepId',a.stepId)
    if(x.taskId&&a.taskId!==x.taskId||x.memberId&&s.ownerId!==x.memberId||!a.dispatchAt)continue
    const row=groups.get(s.kind)||{stage:s.kind,count:0,inputUnits:0,outputUnits:0,elapsedMs:0,missing:0}
    row.count++
    let missing=false
    const elapsedMs=a.finishedAt&&Date.parse(a.finishedAt)-Date.parse(a.dispatchAt)
    for(const [k,v] of Object.entries({inputUnits:a.inputUnits,outputUnits:a.outputUnits,elapsedMs})){
      if(!Number.isFinite(v)){row[k]=null;missing=true}
      else if(row[k]!==null)row[k]+=v
    }
    if(missing)row.missing++
    groups.set(s.kind,row)
  }
  return {items:[...groups.values()]}
}
module.exports={capture,page,lane,progress,stages}
