'use strict'
const {need,one,get,id,str,digest,evidence,message,event,now}=require('./common')
const {redact}=require('../verification')
const requirements=require('./requirements')
const contract=require('./contract')

function edit(b,p,x,remove=false){
  const old=x.id&&one(b.memories,'id',x.id)
  if(old)need(!old.revoked&&old.revision===x.revision,'STALE_REVISION')
  if(remove)need(old,'NOT_FOUND')
  const layer=old?.layer||x.layer
  need(['project','task','member'].includes(layer),'INVALID_LAYER')
  const memberId=old?.memberId||(layer==='member'?get(p,x.memberId).id:undefined)
  const taskId=old?.taskId||(layer==='task'||layer==='member'&&x.taskId?one(b.tasks,'taskId',x.taskId).taskId:undefined)
  const m={layer,memberId,taskId,id:old?.id||id(),revision:(old?.revision||0)+1,
    text:remove?'':str(x.text,4000),revoked:remove,updatedAt:now()}
  if(old){
    need((!x.layer||x.layer===old.layer)&&(!x.taskId||x.taskId===old.taskId)&&(!x.memberId||x.memberId===old.memberId),'NOT_AUTHORIZED')
    Object.assign(old,m)
  }else b.memories.push(m)
  // Invalidate all anchors including previously acknowledged private notes.
  if(old)b.receipts=[]
  b.memoryEpoch=(b.memoryEpoch||0)+1
  event(b,remove?'memory.revoked':'memory.updated')
  return {id:m.id,revision:m.revision}
}
function visible(b,taskId,memberId){
  return b.memories.filter(m=>!m.revoked&&(!m.memberId||m.memberId===memberId)&&(!m.taskId||m.taskId===taskId))
}
// Restrict candidates first. Bound optional context by serialized size, not note count alone.
function terms(text){
  return new Set((text.toLowerCase().match(/[a-z0-9_]{2,}|[\u3400-\u9fff]+/g)||[]).flatMap(w=>
    /^[a-z0-9_]/.test(w)||w.length<=2?[w]:Array.from({length:w.length-1},(_,i)=>w.slice(i,i+2))))
}
function retrieve(b,taskId,memberId,query,legacy=[],budget=12000,search=false,session=false){
  const q=terms(query),seen=new Set(),chosen=[]
  const matches=visible(b,taskId,memberId).concat(legacy).map(m=>{
    let score=!search&&m.taskId?4:0
    for(const key of terms(m.text))if(q.has(key))score++
    return {m,score}
  }).filter(({m,score})=>score||!search&&session&&m.text.length<=120)
    .sort((a,b)=>b.score-a.score||String(b.m.updatedAt).localeCompare(String(a.m.updatedAt)))
  for(const {m} of matches){
    if(chosen.length>=8)break
    if(seen.has(m.text)||!search&&query.includes(m.text))continue
    const size=JSON.stringify(m).length+1
    if(size>budget)continue
    seen.add(m.text);chosen.push(m);budget-=size
  }
  return chosen
}
function memoryRev(b,p,m,notes){
  const selected=new Set(notes.map(x=>x.id))
  return digest([selected.has('project-v1')?p.memory:null,selected.has('member-v1')?m.memory:null,
    b.memories.filter(n=>selected.has(n.id)).map(n=>[n.id,n.revision,n.revoked,n.taskId,n.memberId]),
    ...(b.l2Knowledge||[]).filter(n=>n.memberId===m.id&&selected.has(n.id))
      .map(n=>[n.id,n.revision,n.status,digest(n.text)])])
}
function pack(p,b,t,s,session,allowed=true,sessionNotes,access=s.access){
  need(allowed&&p.id===b.projectId&&b.tasks.includes(t)&&s.taskId===t.taskId,'NOT_AUTHORIZED')
  const member=get(p,s.ownerId)
  const assignment=s.continuation?.remaining||s.revisedAssignment||s.title
  contract.validate(b,t,s)
  if(s.kind==='plan'&&t.designPending)need(contract.minimum(t)<=32,'CONTEXT_TOO_LARGE','独立提案超过计划容量，请拆分任务')
  const required={...contract.fields(t),permissions:access,pending:t.pending||[],
    ...(assignment===t.goal?{assignmentRef:'goal'}:{assignment}),supplements:s.supplements||[]}
  Object.assign(required,require('./guidance').packet(b,t,s))
  if(s.control?.checkpoint)required.checkpoint=s.control.checkpoint
  if(s.continuation?.partialEvidenceId&&(s.control?.checkpoint||t.l2&&s.issueId))required.originalAssignment=s.revisedAssignment||s.title
  if(s.kind==='coordinate')required.issue=require('./issues').packet(b,t,s)
  if(t.l2&&s.repairFor)required.repair=require('../l2/repair').handoff(b,t,s)
  if(t.l2&&s.recoverySource)required.recoverySource=require('../l2/repair').previous(b,t,s)
  if(t.l2&&s.l2Mail)required.letter=require('../l2/dispatch').packet({p,b},t,s)
  if(t.adoption){
    need(digest(t.adoption.manifest)===t.adoption.manifestHash,'STALE_ARTIFACT')
    required.legacyManifest=structuredClone(t.adoption.manifest)
    if(s.legacyInputs)required.legacyInputs=s.legacyInputs
  }
  if(s.kind==='work'&&s.supplements?.length){
    const basis=requirements.assignment(b,t,s)
    required.supplementRefs=requirements.supplementRefs(basis)
    if(s.continuation)required.originalAssignment=basis.assignment
  }
  if(s.kind==='resolve'){
    const designRequest=contract.designRequest(b,t)
    if(designRequest){
      required.designRequest=designRequest
      required.designConditions=require('./conditions').current(b,t)
    }
    const rows=require('./supplements').read(b,t,true).filter(x=>!x.retired)
    if(rows.length)required.supplementSteps=[...new Set(rows.map(x=>x.w))].map(w=>({stepId:w.stepId,key:w.key,assignment:w.title,acceptance:w.acceptance}))
  }
  if(s.kind==='delivery'||s.kind==='review'||s.kind==='projectRepair'){
    // Mandatory even for a session with an acknowledged memory delta.
    Object.assign(required,s.l2Review&&t.l2?require('../l2/review').scope(b,t,s):requirements.scope(b,t))
  }
  if(s.continuation?.resultEvidenceId){
    const c=s.continuation,e=one(b.evidence,'evidenceId',c.resultEvidenceId),a=one(b.attempts,'attemptId',c.attemptId)
    need(s.previousEvidence?.at(-1)===e.evidenceId&&e.kind==='result'&&e.taskId===t.taskId&&e.stepId===s.stepId&&
      a.taskId===t.taskId&&a.stepId===s.stepId&&a.attemptId===e.attemptId&&a.bindingRev===s.bindingRev&&
      a.status==='succeeded'&&a.deliveryState==='acknowledged'&&a.resultRef===e.evidenceId&&
      e.sha256===c.resultHash&&digest(e.body)===e.sha256,'EVIDENCE_CHANGED')
    required.checkpoint={attemptId:a.attemptId,completedRefs:[e.evidenceId],remaining:c.reason,impactEvidenceIds:[]}
    required.continuation={previousAttempt:a.attemptId,reason:c.reason,resultEvidenceId:e.evidenceId,
      sha256:e.sha256,completedResult:e.body}
  }else if(s.continuation){
    const e=one(b.evidence,'evidenceId',s.continuation.partialEvidenceId)
    need(e.kind==='partial'&&e.stepId===s.stepId&&e.taskId===t.taskId&&e.attemptId===s.continuation.attemptId&&
      digest(e.body)===e.sha256,'EVIDENCE_CHANGED')
    required.continuation={previousAttempt:s.continuation.attemptId,reason:s.continuation.reason,
      partialEvidenceId:e.evidenceId,sha256:e.sha256,partial:e.body}
  }
  // A directed letter needs the task contract and the letter itself. It
  // never marks prior artifacts or the session's memory delta as received.
  if(t.l2&&s.l2Mail)return {materials:{required,notes:[],received:[],mode:'full'},ack:null}
  const legacy=[]
  if(p.memory)legacy.push({id:'project-v1',text:p.memory})
  if(member.memory)legacy.push({id:'member-v1',text:member.memory})
  const query=[t.goal,assignment,...t.acceptance,...required.pending,...required.supplements].join('\n')
  const notes=(sessionNotes??retrieve(b,t.taskId,member.id,query,legacy,Math.min(12000,59000-JSON.stringify(required).length),false,!!session))
    .map(({id,revision,text})=>({id,revision,text}))
  if(p.l2&&sessionNotes==null&&!t.adoption&&b.l2Knowledge?.length){
    const own=require('../l2/knowledge').recall(b,member.id,query)
    let budget=12000-JSON.stringify(notes).length
    for(const {id,revision,text} of own){
      const size=JSON.stringify({id,revision,text}).length+1
      if(notes.length>=8||size>budget||notes.some(x=>x.text===text))continue
      notes.push({id,revision,text});budget-=size
    }
  }
  const anchor=digest([p.id,t.taskId,t.planRev,s.bindingRev,session,b.scopeRev,
    ...(p.l0?[s.instanceSessionId||member.currentSessionId,member.routeRev]:[])])
  const prior=session&&b.receipts.find(r=>r.anchor===anchor)
  const hashes=notes.map(n=>digest(n))
  const proofRefs=b.steps.filter(x=>x.taskId===t.taskId&&x.evidenceId&&
    (s.kind!=='work'||s.dependsOn.some(d=>d.producerStepId===x.stepId))).map(x=>x.evidenceId)
  const delta=!!prior&&prior.hashes.every(h=>hashes.includes(h))
  const selected=delta?notes.filter(n=>!prior.hashes.includes(digest(n))):notes
  const materials={required,notes:selected,mode:delta?'delta':'full',
    received:delta?proofRefs.filter(id=>prior.proofRefs?.includes(id)):[]}
  // Budget the same lossless representation the adapter sends. The
  // scheduler still checks the full, unprojected contract on dispatch.
  const wire={...materials,required:contract.requestText(required).required}
  if(JSON.stringify(wire).length>60000){
    materials.notes=wire.notes=[];hashes.length=0
  }
  return {materials,ack:session?{anchor,hashes,proofRefs,rev:b.memoryEpoch||0}:null}
}
function acknowledge(b,receipt){
  if(!receipt||receipt.rev!==(b.memoryEpoch||0))return
  b.receipts=b.receipts.filter(r=>r.anchor!==receipt.anchor)
  b.receipts.push(receipt)
}
function compactTool(b,s,attemptId,body){
  str(body,2_000_000)
  const sha256=digest(body)
  const existing=b.evidence.find(e=>e.attemptId===attemptId&&e.kind==='tool'&&e.sha256===sha256)
  if(existing)return {evidenceId:existing.evidenceId,sha256,duplicate:true}
  const ref=evidence(b,s.taskId,s.stepId,attemptId,body,'tool')
  const all=body.split('\n'),errors=[]
  for(let i=0;i<all.length&&errors.length<5;i++){
    if(/error|fail|exception|错误|失败/i.test(all[i]))errors.push({line:i+1,text:all[i].slice(0,320)})
  }
  ref.summary={evidenceId:ref.evidenceId,sha256,lines:all.length,errors,tail:body.slice(-320)}
  return ref.summary
}
// Accept cumulative public text only. Buffer a possible split control fence.
function toolText(raw){
  return redact(String(raw)).replace(/(?:Bearer\s+|sk-)[A-Za-z0-9._-]{8,}/ig,'[已隐藏]')
}
function safeText(raw,final=false){
  let text=redact(String(raw)).split(/\x60\x60\x60skylore\b/i)[0]
  if(!final)text=text.replace(/\x60{1,3}(?:s(?:k(?:y(?:l(?:o(?:r(?:e)?)?)?)?)?)?)?$/i,'')
  return text.replace(/(?:Bearer\s+|sk-)[A-Za-z0-9._-]{8,}/ig,'[已隐藏]')
}
// Delay boundary whitespace until the next cumulative snapshot makes it
// interior text. Keep progress and incomplete transport fragments verbatim.
function answerText(text,final){return safeText(text,final).trim()}
function updateStream(p,b,s,a,{text,channel='answer',item='main',final=false,fragment=false}){
  need(['answer','progress','unclassified'].includes(channel),'INVALID_CHANNEL')
  const body=channel==='answer'&&!fragment?answerText(text,final):safeText(text,final)
  let m=b.messages.findLast(x=>x.attemptId===a.attemptId&&x.channel===channel&&x.item===item)
  if(!m&&!body)return
  if(m&&m.text===body&&m.sealed)return m
  if(m&&!final&&(m.sealed||!body.startsWith(m.text)))return m
  if(!m||m.sealed||!body.startsWith(m.text)){
    const prior=m?.messageId
    if(m&&!m.sealed)seal(b,m,'corrected')
    m=message(p,b,s.ownerId,'',{...(a.sender?{identityAtSend:a.sender}:{}),taskId:s.taskId,stepId:s.stepId,attemptId:a.attemptId,item,
      ...(a.sessionId?{sessionId:a.sessionId,routeRev:a.routeRev}:{}),
      streamId:id(),channel,sealed:false,throughSeq:0,replayFloor:1,parts:[],replacesMessageId:prior,
      contentKind:prior?'correction':'snapshot'})
  }
  if(body!==m.text){
    const suffix=body.slice(m.text.length)
    m.text=body
    advance(b,m,'message.append',suffix)
  }
  if(final)seal(b,m)
  return m
}
function advance(b,m,kind,text){
  const seq=++m.throughSeq
  const e=event(b,kind,{messageId:m.messageId,streamId:m.streamId,seq,attemptId:m.attemptId,taskId:m.taskId})
  m.parts.push({eventId:e.eventId,seq,kind,text})
  if(m.parts.length>64){m.parts.shift();m.replayFloor++}
}
function seal(b,m,reason){
  if(!m.sealed){m.sealed=true;m.incompleteReason=reason;advance(b,m,'message.sealed')}
}
function streamRead(b,{streamId,afterSeq=0}){
  need(!!streamId&&Number.isSafeInteger(afterSeq)&&afterSeq>=0,'INVALID_STREAM')
  const {parts,...m}=one(b.messages,'streamId',streamId)
  need(afterSeq<=m.throughSeq,'STALE_REVISION')
  const expired=afterSeq+1<m.replayFloor
  return {...m,expired,events:expired?[]:parts.filter(x=>x.seq>afterSeq)}
}
module.exports={answerText,memoryRev,retrieve,toolText,edit,visible,pack,acknowledge,compactTool,updateStream,streamRead,seal,safeText}
