'use strict'
// Import only from the authoritative project's public legacy records. Webview
// payloads never supply a source message, artifact, authorization or owner.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
const core=require('../core')
const {need,str,id,now,digest,binding,position,one,event,message}=require('./common')
const {safeText}=require('./context')
const active=s=>['starting','running','pausing','reconciling'].includes(s.state)
const clean=s=>safeText(String(s||''),true).trim()
const taskOf=(b,tid)=>b.tasks.find(t=>t.taskId===tid)
// H1d stores have no explicit counter. Each successful recheck archives
// exactly one previous manifest in the same transaction as its receipt.
const manifestRev=a=>1+(a.history?.length??0)
const roleKeys=['agentId','plannerId','reviewerId']
function fileHash(root,item){
  if(!root||typeof item?.path!=='string'||!item.path||path.isAbsolute(item.path)||
     item.path.split(/[\\/]/).some(x=>!x||x==='..'||x.startsWith('.'))||/[:\0]/.test(item.path))return null
  try{
    const base=fs.realpathSync(root),target=path.resolve(base,item.path)
    if(fs.realpathSync(target)!==target||!target.startsWith(base+path.sep))return null
    const st=fs.statSync(target)
    if(!st.isFile()||st.size>64*1024*1024)return null
    return crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex')
  }catch{return null}
}
function sameRoot(a,b){
  try{return !!a&&!!b&&fs.realpathSync(a)===fs.realpathSync(b)}catch{return false}
}
// A report without an explicit digest is a lead, never proof of reuse.
function artifactRefs(m,root){
  const list=Array.isArray(m.artifacts)?m.artifacts.slice():[]
  for(const match of String(m.text||'').matchAll(/^([0-9a-f]{64})  ([^\r\n]+)$/gm)){
    if(!list.some(f=>f?.path===match[2]&&f?.sha256===match[1]))list.push({path:match[2],sha256:match[1]})
  }
  if(list.length>64)return [{invalid:true}]
  return list.map(f=>{
    if(!f||typeof f.path!=='string'||f.path.length>512||!/^[0-9a-f]{64}$/.test(f.sha256))return {invalid:true}
    return {path:f.path,expected:f.sha256,actual:fileHash(root,f)}
  })
}
// A legacy worker can rotate while returning from a dependency wait.
// Only a completed, same-turn rollover can explain an old binding. Never
// use ancestry alone, follow a fork, or redirect a new job to the old room.
function continuedWork(p,taskId,m,room,rows,prior){
  if(m.provider!=='codex'||prior.stage!=='work'||!prior.wait?.id)return false
  const later=rows.slice(rows.indexOf(prior)+1).filter(r=>r.turn===prior.turn)
  const next=later.find(r=>r.from===m.id)
  if(!next||next.stage!=='work'||next.boundRoomId!==room.id||!next.handoff||
    !Number.isFinite(prior.at)||!Number.isFinite(next.at)||next.at<prior.at)return false
  const between=later.slice(0,later.indexOf(next))
  const assignment=between.findLast(r=>r.stage==='coordinate'&&r.from===p.plannerId)
  if(!assignment||!between.some(r=>r.stage==='work'&&r.from===prior.wait.id&&!r.wait&&!r.error&&!r.blocked)||
    !next.contextRefs?.some(x=>x.kind==='task'&&x.id===assignment.id)||
    !assignment.deliveries?.some(d=>d.kind==='task'&&d.to===m.id))return false
  const old=p.rooms.find(r=>r.id===prior.boundRoomId&&r.privateTo===m.id&&!r.readOnly)
  const a=old?.codexThread,b=room.codexThread
  const {validId}=require('../native')
  if(!validId(a?.id)||!validId(b?.id)||a.id===b.id||a.cwd!==b.cwd||a.handoffPending||b.handoffPending||
    b.forkedFromId||b.continuedFromId!==a.id||!Number.isSafeInteger(b.sequence)||b.sequence<2||
    b.sequence!==(a.sequence??1)+1||next.handoff.from!==a.id||next.handoff.to!==b.id)return false
  if(p.rooms.some(r=>r!==old&&r!==room&&[a.id,b.id].includes(r.codexThread?.id)))return false
  const source=p.rooms.find(r=>!r.privateTo&&r.messages.includes(prior)&&r.messages.includes(next))
  if(!source||prior.codexTrace?.turnId===next.codexTrace?.turnId)return false
  return [[old,prior],[room,next]].every(([dest,row])=>{
    if(row.provider!==m.provider||row.codexAccess!==core.memberAccess(p,m)||row.role!==m.role||
      row.position!==position(p,m)||row.codexTrace?.threadId!==dest.codexThread.id||!validId(row.codexTrace.turnId))return false
    const copies=dest.messages.filter(x=>x.sourceRoomId===source.id&&x.sourceMessageId===row.id)
    const [copy]=copies
    return copies.length===1&&copy.taskId===taskId&&copy.turn===row.turn&&copy.from===m.id&&copy.at===row.at&&
      copy.codexTrace?.threadId===row.codexTrace.threadId&&copy.codexTrace.turnId===row.codexTrace.turnId
  })
}
function roster(p,profiles,ids,rows,taskId){
  return ids.map(mid=>{
    const m=p.members.find(m=>m.id===mid)
    if(!m)return {memberId:mid,changed:true,bound:false}
    const profile=profiles.find(x=>x.id===m.provider)
    const room=p.rooms.find(r=>r.id===m.boundRoomId&&r.privateTo===mid&&!r.readOnly)
    const native=room?.codexThread,access=core.memberAccess(p,m)
    const bound=!!room&&!!profile&&profile.kind!=='echo'&&(profile.kind!=='codex'||!!native?.id&&sameRoot(p.root,native.cwd))
    const changed=!bound||rows.some(r=>{
      if(r.from!==mid)return false
      if(r.codexAccess&&r.codexAccess!==access||r.provider&&r.provider!==m.provider||
         r.position&&r.position!==position(p,m)||r.role&&r.role!==m.role)return true
      const moved=r.boundRoomId&&r.boundRoomId!==room.id||r.codexTrace?.threadId&&r.codexTrace.threadId!==native?.id
      return moved&&(profile.kind!=='codex'||!continuedWork(p,taskId,m,room,rows,r))
    })
    return {memberId:mid,position:position(p,m),access,bound,changed,rev:binding(p,m),
      stamp:digest([profile,m.name,native?.id,native?.cwd])}
  })
}
function inspect({p,b,db},taskId,profiles){
  str(taskId,128)
  const conflicts=new Set(),bad=code=>conflicts.add(code)
  const cards=p.tasks.filter(t=>t.id===taskId),card=cards[0]
  need(card,'NOT_FOUND')
  const existing=taskOf(b,taskId)
  if(cards.length!==1||db.projects.filter(x=>x.id===p.id).length!==1||db.boards.filter(x=>x.projectId===p.id).length>1||
     existing&&(!existing.adoption||b.tasks.filter(x=>x.taskId===taskId).length!==1)||
     !existing&&[b.steps,b.attempts,b.inbox,b.messages,b.evidence].some(xs=>xs.some(x=>x.taskId===taskId||x.linkedTaskId===taskId)))bad('SOURCE_CONFLICT')
  if(card.status==='done')bad('TASK_DONE')
  if(!card.lastTurn||!card.source?.message||!card.source.room)bad('SOURCE_MISSING')
  const publicRooms=p.rooms.filter(r=>!r.privateTo)
  const requests=publicRooms.flatMap(r=>r.messages.filter(m=>m.from==='user'&&m.taskId===taskId&&m.mode==='auto').map(q=>({r,q})))
    .sort((a,b)=>a.q.at-b.q.at)
  const source=requests.filter(({q,r})=>q.id===card.source?.message&&r.id===card.source?.room)
  const original=source[0]?.q,last=requests.at(-1)?.q
  if(!original||!last)bad('SOURCE_MISSING')
  if(source.length!==1||original!==requests[0]?.q||last?.turn!==card.lastTurn||
    new Set(requests.map(x=>x.q.turn)).size!==requests.length)bad('SOURCE_CONFLICT')
  const roles=core.projectRoles(p),allowed=new Set(Object.values(roles))
  try{core.requireRoles(p,roles)}catch{bad('BINDING_CHANGED')}
  if(roleKeys.some(k=>core.taskRoles(p,card)[k]!==roles[k]))bad('BINDING_CHANGED')
  const rows=[],history=[],supplements=[],waits=[],uncertain=[],remaining=[],reuse=[],references=[]
  const add=(list,r,title,reason,ownerId,extra={})=>list.push({id:r.id,title:clean(title).slice(0,240),reason,ownerId,...extra})
  for(const {q,r} of requests){
    if(!q.id||!q.turn||!Number.isFinite(q.at)||typeof q.text!=='string'||!q.text.trim()||!Array.isArray(q.roster)||!Array.isArray(q.recipients)||!Array.isArray(q.stages)||
       q.recipients.length!==q.stages.length||q.stages[0]!=='brief'||q.recipients[0]!==roles.agentId||
       publicRooms.flatMap(x=>x.messages).filter(x=>x.id===q.id).length!==1)bad('SOURCE_CONFLICT')
    if(roleKeys.some(k=>q[k]!==roles[k]))bad('BINDING_CHANGED')
    const turn=r.messages.filter(m=>m.turn===q.turn||m.parentTurn===q.turn)
    history.push({room:r.id,turn})
    if(q!==original)supplements.push(clean(q.text))
    const answers=turn.filter(x=>x.from!=='user')
    if(answers.length>q.stages?.length||new Set(turn.map(m=>m.id)).size!==turn.length)bad('SOURCE_CONFLICT')
    for(const steer of turn.filter(m=>m.mode==='steer')){
      const answer=answers[steer.stepIndex]
      if(steer.from!=='user'||steer.requestId!==q.id||steer.to!==q.recipients?.[steer.stepIndex]||
        steer.stepStage!==q.stages?.[steer.stepIndex]||!steer.codexTrace?.turnId||!steer.codexTrace.threadId||
        !answer||answer.codexTrace?.turnId!==steer.codexTrace.turnId||
        answer.codexTrace?.threadId!==steer.codexTrace.threadId)bad('RECONCILE_REQUIRED')
      if(!steer.id||!Number.isFinite(steer.at)||!String(steer.text||'').trim())bad('SOURCE_CONFLICT')
      references.push({id:steer.id,kind:'steer',ownerId:steer.to,requestId:q.id,stepIndex:steer.stepIndex,body:clean(steer.text)})
      supplements.push(clean(steer.text))
    }
    const jobs=new Map(),reports=new Map()
    for(const [i,m] of answers.entries()){
      rows.push(m)
      if(!m.id||m.stage!==q.stages?.[i]||m.from!==q.recipients?.[i]||m.taskId&&m.taskId!==taskId)bad('SOURCE_CONFLICT')
      if(m.stage==='brief'&&!m.error)references.push({id:m.id,kind:'brief',body:clean(m.text)})
      if(['plan','replan','coordinate'].includes(m.stage)){
        if(m.from!==roles.plannerId)bad('BINDING_CHANGED')
        if(m.stage==='replan'){jobs.clear();reports.clear()}
        for(const d of m.deliveries||[])if(d.kind==='task'){
          if(!Number.isInteger(d.start)||!Number.isInteger(d.end)||d.start<0||d.end<=d.start||d.end>m.text.length||
            !Array.isArray(q.roster)||!q.roster.includes(d.to)||!q.recipients?.includes(d.to))bad('SOURCE_CONFLICT')
          jobs.set(d.to,{id:m.id,start:d.start,end:d.end,task:clean(m.text.slice(d.start,d.end))})
        }
      }
      if(m.stage==='work'){
        const job=jobs.get(m.from)
        if(!job||(!m.error&&!m.contextRefs?.some(ref=>ref.kind==='task'&&ref.id===job.id&&ref.start===job.start&&ref.end===job.end)))bad('SOURCE_CONFLICT')
        reports.set(m.from,m)
        if(q!==last&&!m.error&&job)references.push({id:m.id,kind:'prior-report',ownerId:m.from,
          assignment:job.task,body:clean(m.text),turn:q.turn,files:artifactRefs(m,p.root)})
      }
      if(m.error||m.stopped||m.approvals?.denied||m.incomplete||m.issue&&!m.issue.checked)
        add(uncertain,m,m.stage,'终止或影响待核实',m.from)
    }
    if(answers.length<(q.stages?.length||0)&&!answers.at(-1)?.blocked&&!answers.at(-1)?.error)
      add(uncertain,q,'缺少本轮终态','在途状态未知',q.recipients?.[answers.length])
    if(q===last){
      for(const m of Array.isArray(q.roster)?q.roster:[])if(jobs.size?jobs.has(m):!q.workers||q.workers.includes(m))allowed.add(m)
      for(const [mid,j] of jobs){
        const m=reports.get(mid),key={id:j.id+'/'+j.start}
        if(m?.wait)waits.push(clean(m.wait.reason)+' · '+clean(m.wait.remaining))
        if(!allowed.has(mid)||position(p,p.members.find(v=>v.id===mid)||{})!=='worker')bad('BINDING_CHANGED')
        if(!m||m.error||m.blocked||m.wait||m.issue||!m.text?.trim()){
          if(m)references.push({id:m.id,kind:'partial',ownerId:mid,assignment:j.task,body:clean(m.text),files:artifactRefs(m,p.root)})
          add(remaining,key,m?.wait?.remaining||m?.issue?.remaining||j.task,m?.wait?'依赖待满足':m?'仅核清后补差':'未完成',mid,
            m?.wait?{waitFor:m.wait.id}:{});continue
        }
        const files=artifactRefs(m,p.root)
        const ref={id:m.id,ownerId:mid,kind:'report',assignment:j.task,body:clean(m.text),files}
        references.push(ref)
        const ok=files.length&&files.every(f=>f.actual&&f.actual===f.expected)
        add(ok?reuse:remaining,m,j.task,ok?'原件可核对':files.length?'原件缺失或已变，先核验':'仅有报告，先核验',mid,
          {sha256:digest(ref),verify:!ok})
      }
    }
  }
  if(uncertain.length)bad('RECONCILE_REQUIRED')
  if(db.legacyLeases.length||!existing&&db.boards.some(x=>x.steps.some(active)))bad('BUSY')
  const members=roster(p,profiles,[...allowed],rows,taskId)
  if(members.some(m=>m.changed)||!members.some(m=>m.position==='worker'))bad('BINDING_CHANGED')
  const native=members.map(m=>p.rooms.find(r=>r.id===p.members.find(x=>x.id===m.memberId)?.boundRoomId)?.codexThread?.id).filter(Boolean)
  if(new Set(native).size!==native.length)bad('BINDING_CHANGED')
  if(typeof original?.text!=='string'||clean(original.text)!==original.text.trim()||supplements.some(x=>!x))bad('SOURCE_CONFLICT')
  const sourceHash=digest([db.origin,p.id,card,history]),bindingHash=digest(members)
  const manifest={sourceHash,supplements,waits,reuse,remaining,references,notes:clean(card.notes)}
  const manifestHash=digest(manifest),a=existing?.adoption
  if(a){
    if(a.sourceHash!==sourceHash)bad('SOURCE_CONFLICT')
    if(a.bindingHash!==bindingHash)bad('BINDING_CHANGED')
    if(a.state==='pending_start'){
      const conflict=pendingConflict(p,b,existing)
      if(conflict)bad(conflict)
    }
    if(a.manifestHash!==manifestHash||a.state!=='pending_start'&&digest(a.manifest)!==manifestHash)bad('STALE_ARTIFACT')
  }
  const sourceRev=db.revision,ownerRev=a?.ownerRev||0
  const previewHash=digest([sourceRev,sourceHash,ownerRev,bindingHash,manifestHash])
  const view={projectId:p.id,taskId,title:clean(card.title),goal:clean(original?.text),sourceRev,sourceHash,manifestHash,
    members:members.map(({stamp,rev,...m})=>m),supplements,waits,ownerRev,previewHash,eligible:!a&&!conflicts.size,
    conflicts:[...conflicts],reuse,remaining,uncertain}
  const pending=a?.state==='pending_start'&&conflicts.size===1&&conflicts.has('STALE_ARTIFACT')
    ? pendingDelta(existing,view,manifest) : undefined
  return {view,manifest,original,card,members,bindingHash,existing,pending}
}
function validOrigin(b,t){
  const i=b.inbox.find(i=>i.inboxId===t.inboxId),m=b.messages.find(m=>m.messageId===i?.sourceMessageId)
  return m?.sealed&&m.senderId==='user'&&m.channel==='request'&&i?.intent==='legacy'&&i.state==='linked'&&
    i.linkedTaskId===t.taskId&&m.taskId===t.taskId&&digest([i,m,t.goal,t.roles,t.roster])===t.adoption.originHash
}
// A paused running task is never a pending handover. Check both the sealed
// request and the receipt for the authoritative version before offering edits.
function pendingConflict(p,b,t){
  const a=t.adoption,r=a.commitReceipt,rev=manifestRev(a)
  if(!validOrigin(b,t)||!r||r.taskId!==t.taskId||a.adoptionId!==r.adoptionId||
    !a.proof?.evidenceHash||a.proof.previewHash!==a.previewHash||
    a.previewHash!==digest([a.sourceRev,a.sourceHash,0,a.bindingHash,r.manifestHash])||
    !a.manifest||digest(a.manifest)!==a.manifestHash)return 'SOURCE_CONFLICT'
  const last=a.history?.at(-1)
  const receipt=b.commands.find(c=>c.id===(last?last.commandId:a.commitCommandId))?.result
  if(!receipt||receipt.taskId!==t.taskId||receipt.adoptionId!==a.adoptionId||
    receipt.state!=='pending_start'||receipt.manifestHash!==a.manifestHash||
    (receipt.manifestRev??1)!==rev||receipt.planRev!==t.planRev||t.planRev!==r.planRev||
    receipt.ownerRev!==a.ownerRev||a.ownerRev!==r.ownerRev||t.executor)return 'OWNER_CHANGED'
  const steps=b.steps.filter(s=>s.taskId===t.taskId),s=steps[0]
  if(!t.paused||t.phase!=='clarify'||t.hold||t.designPending||a.startedAt||a.startCommandId||
    steps.length!==1||s.kind!=='brief'||s.state!=='queued'||s.activeAttemptId||
    b.attempts.some(x=>x.taskId===t.taskId||x.stepId===s.stepId)||
    require('./issues').openFor(b,t).length)return 'RECONCILE_REQUIRED'
  const leader=p.members.find(m=>m.id===p.leaderId)
  if(!leader||s.planRev!==t.planRev||s.ownerId!==p.leaderId||s.title!==t.goal||
    !t.roster.some(m=>m.id===s.ownerId&&m.rev===s.bindingRev)||
    s.access!==core.memberAccess(p,leader))return 'BINDING_CHANGED'
}
function pendingDelta(t,v,manifest){
  const a=t.adoption,prior=a.manifest.references,changed=[]
  const items=new Map([...v.remaining,...v.reuse].map(item=>[item.id,item]))
  if(prior.length!==manifest.references.length)return
  for(const [index,ref] of manifest.references.entries()){
    const old=prior[index]
    if(digest(ref)===digest(old))continue
    // Only file observations may change. Paths, expected hashes and every
    // original assignment are still derived from the same public records.
    if(!ref.files?.length||old.files?.length!==ref.files.length||
      digest({...ref,files:old.files})!==digest(old)||
      ref.files.some((file,j)=>file.path!==old.files[j].path||file.expected!==old.files[j].expected))return
    const item=ref.kind==='report'&&items.get(ref.id)
    changed.push({id:ref.id,ownerId:ref.ownerId,title:item?.title||ref.assignment.slice(0,240),
      reason:item?.reason||'历史参考原件变化，保留原有待办范围'})
  }
  if(!changed.length)return
  const recheckHash=digest([v.previewHash,a.adoptionId,t.planRev,manifestRev(a),a.manifestHash])
  return {recheckHash,manifestHash:v.manifestHash,changed,reuse:v.reuse,remaining:v.remaining}
}
function projection(t,conflicts=[]){
  const a=t.adoption
  const {adoptionId,state,ownerRev,manifestHash,sourceHash}=a
  const {reuse=[],remaining=[]}=a.manifest||{}
  return {adoptionId,state,ownerRev,manifestRev:manifestRev(a),manifestHash,sourceHash,reuse,remaining,uncertain:[],conflicts}
}
function preview(ctx,x,profiles){
  const info=inspect(ctx,x.taskId,profiles),{view,existing}=info
  if(existing?.adoption){
    view.adoption=projection(existing,view.conflicts)
    if(info.pending)view.adoption.pendingRecheck=info.pending
    const delta=existing.adoption.state==='started'&&changes(ctx,existing,info)
    if(delta){
      view.adoption.affectedStepIds=delta.affected
      if(delta.canRecheck)view.adoption.recheckHash=view.previewHash
    }
  }
  return view
}
function check(ctx,t,profiles,s){
  if(!t.adoption)return
  const info=inspect(ctx,t.taskId,profiles),{view}=info
  const delta=s?.kind==='work'&&changes(ctx,t,info)
  need(!view.conflicts.length||delta&&!delta.affected.includes(s.stepId),view.conflicts[0])
  need(validOrigin(ctx.b,t),'SOURCE_CONFLICT')
}
function validateInput(info,op,x){
  const {existing:t,view:v}=info
  if(op==='adoption.recheck'){
    const a=t?.adoption
    need(a&&a.adoptionId===x.adoptionId,'ADOPTION_REQUIRED')
    need(a.state==='pending_start','ADOPTION_STARTED')
    const conflict=v.conflicts.find(code=>code!=='STALE_ARTIFACT')
    need(!conflict,conflict)
    need(info.pending&&info.pending.recheckHash===x.recheckHash,'STALE_PREVIEW')
    need(x.ownerRev===a.ownerRev&&x.planRev===t.planRev&&x.manifestRev===manifestRev(a)&&
      x.manifestHash===a.manifestHash,'STALE_REVISION')
    return
  }
  need(!v.conflicts.length,v.conflicts[0])
  if(op==='adoption.commit'){
    if(t){
      need(manifestRev(t.adoption)===1&&x.previewHash===t.adoption.previewHash&&x.sourceRev===t.adoption.sourceRev&&
        x.ownerRev===0&&x.manifestHash===t.adoption.manifestHash,'STALE_PREVIEW')
      return
    }
    need(v.eligible&&v.previewHash===x.previewHash&&v.sourceRev===x.sourceRev&&v.ownerRev===x.ownerRev&&
      v.manifestHash===x.manifestHash,'STALE_PREVIEW')
  }else{
    need(t?.adoption&&t.adoption.adoptionId===x.adoptionId,'ADOPTION_REQUIRED')
    need(t.adoption.state==='pending_start','ADOPTION_STARTED')
    need(t.paused&&!t.executor&&v.ownerRev===x.ownerRev&&t.planRev===x.planRev&&v.manifestHash===x.manifestHash&&
      (x.manifestRev===undefined?1:x.manifestRev)===manifestRev(t.adoption),'STALE_REVISION')
  }
}
async function authorize(ctx,op,x,profiles,options){
  const info=inspect(ctx,x.taskId,profiles)
  validateInput(info,op,x)
  if(op==='adoption.commit'&&info.existing)return
  const v=info.view
  if(op==='adoption.recheck'){
    const detail=[ctx.p.name,v.taskId,v.title,'仅更新清单，继续暂停。确认后仍须另行启动。',
      ...info.pending.changed.map(x=>x.title+' · '+x.reason),
      '保留复用 '+v.reuse.length+'，待办 '+v.remaining.length,'原清单 '+x.manifestHash,'新清单 '+v.manifestHash].join('\n')
    need(await options.confirm?.(op,detail),'NOT_AUTHORIZED')
    return {at:now(),recheckHash:info.pending.recheckHash}
  }
  const detail=[ctx.p.name,v.taskId,v.title,v.goal,'有效补充 '+v.supplements.join(' / '),
    '待做 '+v.remaining.map(x=>x.title).join(' / '),'清单 '+v.manifestHash].join('\n')
  if(op==='adoption.commit'){
    const proof=await options.handover?.(detail)
    need(proof?.exclusive===true&&proof.terminated===true&&proof.cleared===true&&
      typeof proof.evidence==='string'&&proof.evidence.trim(),'RECONCILE_REQUIRED')
    return {at:now(),evidenceHash:digest(proof.evidence),previewHash:v.previewHash}
  }
  need(await options.confirm?.(op,detail),'NOT_AUTHORIZED')
  return {at:now(),previewHash:v.previewHash}
}
function apply(ctx,op,x,cid,profiles,proof){
  const {p,b}=ctx,info=inspect(ctx,x.taskId,profiles)
  validateInput(info,op,x)
  const {view:v,manifest,original,card,members,bindingHash,existing:t}=info
  const {taskId,manifestHash,sourceHash,sourceRev,previewHash}=v
  if(op==='adoption.recheck'){
    const a=t.adoption,{recheckHash,changed}=info.pending
    need(proof?.recheckHash===recheckHash,'STALE_PREVIEW')
    const changedIds=changed.map(item=>item.id)
    ;(a.history??=[]).push({manifest:a.manifest,manifestHash:a.manifestHash,commandId:cid,
      at:proof.at,recheckHash,changedIds,affected:[]})
    a.manifest=manifest
    a.manifestHash=manifestHash
    const current={taskId,adoptionId:a.adoptionId,state:a.state,manifestRev:manifestRev(a)}
    event(b,'adoption.rechecked',{...current,changedIds,affected:[]})
    return {...current,planRev:t.planRev,ownerRev:a.ownerRev,manifestHash,recheckHash,paused:true}
  }
  if(op==='adoption.start'){
    need(proof?.previewHash===previewHash,'STALE_PREVIEW')
    Object.assign(t.adoption,{state:'started',startedAt:proof.at,startCommandId:cid})
    t.paused=false
    event(b,'adoption.started',{taskId})
    return {taskId,adoptionId:x.adoptionId,manifestRev:manifestRev(t.adoption),manifestHash,planRev:t.planRev,state:'started',paused:false}
  }
  if(t)return {...t.adoption.commitReceipt,existing:true}
  need(proof?.previewHash===previewHash&&proof.evidenceHash,'RECONCILE_REQUIRED')
  const adoptionId=id(),createdAt=new Date(original.at).toISOString()
  const row=message(p,b,'user',original.text,{taskId,channel:'request',recipientIds:[p.leaderId],createdAt,
    legacy:true,originalId:original.id})
  const inbox={inboxId:id(),sourceMessageId:row.messageId,linkedTaskId:taskId,memberId:p.leaderId,
    state:'linked',intent:'legacy',text:original.text,receivedAt:createdAt,inboxRev:1}
  b.inbox.push(inbox)
  const receipt={taskId,adoptionId,planRev:1,ownerRev:1,manifestHash,paused:true,state:'pending_start',existing:false}
  const task={taskId,inboxId:inbox.inboxId,displayNo:'T'+String(1+b.tasks.filter(t=>!t.question).length).padStart(2,'0'),
    goal:original.text,title:card.title,createdAt,question:false,paused:true,phase:'clarify',planRev:1,contractRev:1,
    acceptance:[],decisions:[],proposals:[],pending:[],submissions:[],roles:core.projectRoles(p),
    roster:members.map(m=>({id:m.memberId,rev:m.rev}))}
  task.adoption={adoptionId,state:receipt.state,ownerRev:1,manifest,manifestHash,sourceHash,sourceRev,previewHash,
    bindingHash,commitCommandId:cid,commitReceipt:receipt,proof,originHash:digest([inbox,row,task.goal,task.roles,task.roster])}
  b.tasks.push(task)
  require('./flow').insert(ctx,task,'brief',task.goal)
  event(b,'adoption.committed',{taskId,adoptionId})
  return receipt
}
function guard(ctx,op,x,profiles){
  const {b}=ctx
  const taskId=op.startsWith('step.')||op==='attempt.reconcile'?one(b.steps,'stepId',x.stepId).taskId:x.taskId
  const t=taskOf(b,taskId)
  if(!t?.adoption||!['task.pause','task.continue','task.resume','step.pause','step.interrupt','step.terminate','step.continue','step.restart',
    'attempt.reconcile','decision.answer','inbox.resolve','inbox.submit'].includes(op))return
  need(t.adoption.state==='started','ADOPTION_REQUIRED')
  if(op.startsWith('task.'))need(x.ownerRev===t.adoption.ownerRev,'OWNER_CHANGED')
  if(op==='task.resume'&&x.recheckHash){
    const info=inspect(ctx,t.taskId,profiles)
    need(info.view.previewHash===x.recheckHash&&changes(ctx,t,info)?.canRecheck,'STALE_PREVIEW')
  }else if(!['task.pause','step.pause','step.terminate','attempt.reconcile'].includes(op))check(ctx,t,profiles)
}
function legacy(db,pid,tid){
  if(tid)need(!db.boards.some(b=>b.projectId===pid&&b.tasks.some(t=>t.taskId===tid&&t.adoption)),'LEGACY_READ_ONLY')
}
module.exports={inspect,preview,projection,check,authorize,apply,guard,legacy}

// An external change invalidates consumers and their descendants. Keep the
// signed source intact. A fresh observation is usable only for verification.
function changes({b},t,info){
  const a=t.adoption,flow=require('./flow')
  if(!a||info.view.conflicts.join()!=='STALE_ARTIFACT'||digest(a.manifest)!==a.manifestHash)return
  const changed=a.manifest.references.filter(x=>x.kind==='report'&&
    !info.manifest.references.some(y=>digest(x)===digest(y))).map(x=>x.id)
  if(!changed.length)return
  const work=flow.workFor(b,t)
  const keys=work.filter(w=>w.legacyInputs?.some(key=>changed.includes(key))).map(w=>w.key)
  if(!keys.length||changed.some(key=>!work.some(w=>w.legacyInputs?.includes(key))))return
  const affected=flow.closure(work,keys)
  const canRecheck=a.state==='started'&&!t.paused&&!t.hold&&!t.designPending&&
    ['executing','review'].includes(t.phase)&&!flow.stepsOf(b,t).some(active)&&
    !require('./issues').openFor(b,t).length&&!work.some(w=>affected.includes(w.stepId)&&
      (w.awaitingRelease||w.continuation||!['queued','waiting_dependency','succeeded'].includes(w.state)))
  return {changed,keys,affected,canRecheck}
}
function recheck(ctx,t,x,profiles,proof){
  const info=inspect(ctx,t.taskId,profiles),delta=changes(ctx,t,info)
  need(delta?.canRecheck&&t.planRev===x.planRev&&t.adoption.ownerRev===x.ownerRev&&
    info.view.previewHash===x.recheckHash&&proof?.recheckHash===x.recheckHash,'STALE_PREVIEW')
  const a=t.adoption
  ;(a.history??=[]).push({manifest:a.manifest,manifestHash:a.manifestHash,at:now(),affected:delta.affected})
  a.manifest=info.manifest;a.manifestHash=info.view.manifestHash
  require('./contract').seal(t)
  require('./flow').reopen(ctx,t,delta.keys,'原件已变更，仅核对差额并复测受影响部分。不得重复其他工作。')
  event(ctx.b,'adoption.rechecked',{taskId:t.taskId,affected:delta.affected})
}
module.exports.recheck=recheck
