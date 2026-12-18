'use strict'
const {need,str,digest}=require('./common')
const design=require('./design')
const conditions=require('./conditions')

// Only a completed brief can establish the scope of a task. The source inbox,
// public result and structured requirements remain separate durable records.
function goal(b,t){
  const i=b.inbox.find(x=>x.inboxId===t.inboxId)
  const m=i&&b.messages.find(x=>x.messageId===i.sourceMessageId)
  need(i?.linkedTaskId===t.taskId&&i.text===t.goal&&m?.taskId===t.taskId&&m.text===t.goal,'STALE_SUBMISSION')
}
function establish(b,t,s,text,meta){
  goal(b,t)
  function list(value){
    if(value===undefined)return []
    need(Array.isArray(value),'INVALID_CONTROL')
    return value.map(x=>str(x,80000))
  }
  t.acceptance=list(meta.acceptance)
  if(!t.acceptance.length)t.acceptance=[text]
  t.domains=list(meta.domains)
  t.prerequisites=list(meta.prerequisites)
  const explicit=/先.{0,40}(?:提案|设计|定稿|裁决|讨论)|(?:裁决|定稿|确认|评审).{0,10}(?:才|后).{0,10}(?:实施|开发|执行|实现)/u
  const frozen=meta.contractFrozen===true||/(?:沿用|已冻结|已定稿).{0,20}(?:契约|方案|接口)|(?:契约|方案|接口)已(?:冻结|定稿)/u.test(t.goal)
  const gated=conditions.establish(b,t,s,meta)
  const {remaining}=require('./intervention').scoped(t.goal)
  t.designPending=gated||meta.requiresDecision===true||[remaining,...t.acceptance,...t.prerequisites].some(x=>explicit.test(x))||
    (!frozen&&/先设计再执行/u.test(t.goal))
  t.contractFrozen=frozen&&!t.designPending
  s.designRequired=t.designPending
  t.briefId=s.stepId
  seal(t)
}
function fields(t){
  return {...(t.adoption?{legacyManifestHash:t.adoption.manifestHash}:{}),taskId:t.taskId,planRev:t.planRev,contractRev:t.contractRev,...require('./plan-history').requirements(t),goalRef:t.inboxId,prerequisites:t.prerequisites,domains:t.domains,decisions:t.decisions,
    ...(t.plan?{plan:t.plan}:{}),requiresDecision:t.designPending,contractFrozen:t.contractFrozen}
}
// Build a request-only view. Keep the sealed values and every source row
// unchanged for dispatch validation and replay. Only prose fields take part:
// identifiers, role names, labels and control values must remain literal.
function requestText(required){
  const first=new Map(),view=structuredClone(required)
  let linked=false
  function body(value,path){
    if(typeof value!=='string'||!value)return value
    const textRef=first.get(value)
    if(textRef){linked=true;return {textRef}}
    first.set(value,path)
    return value
  }
  function fields(row,path,keys){
    for(const key of keys)if(typeof row?.[key]==='string')row[key]=body(row[key],path+'.'+key)
  }
  function list(key){
    view[key]?.forEach((value,i)=>{view[key][i]=body(value,'required.'+key+'['+i+']')})
  }
  // Prefer a complete task acceptance, even when it came from a plain brief.
  list('acceptance')
  fields(view,'required',['goal','plan','assignment','originalAssignment'])
  for(const key of ['prerequisites','pending','supplements'])list(key)
  fields(view.continuation,'required.continuation',['partial','reason'])
  view.decisions?.forEach((d,i)=>fields(d,'required.decisions['+i+']',['question','answer','decision','reason']))
  for(const key of ['stepRequirements','supplementSteps'])view[key]?.forEach((row,i)=>{
    const path='required.'+key+'['+i+']'
    fields(row,path,['acceptance','assignment','feedback','remaining'])
    row.supplements?.forEach((item,j)=>fields(item,path+'.supplements['+j+']',['text']))
  })
  function lookup(value){
    const ref=first.get(value)
    if(ref)linked=true
    return ref
  }
  return {required:view,body,fields,lookup,get linked(){return linked}}
}
function seal(t){t.contractHash=digest([t.briefId,fields(t)])}
function minimum(t){
  const pair=/两个领域|双方独立提案|跨领域|(?:两|2)[项个份](?:独立)?提案/u
  return Math.max([t.goal,...t.acceptance,...t.prerequisites].some(x=>pair.test(x))?2:1,new Set(t.domains).size)
}
function coverage(t,items){
  const domains=[...new Set(t.domains)]
  need(items.length>=minimum(t)&&new Set(items.map(x=>x.owner)).size>=minimum(t),'MISSING_PROPOSALS')
  // Extra proposals may not hide two required domains assigned to one author.
  const covered=new Map()
  function assign(domain,seen){
    for(const {domain:d,owner} of items){
      if(d!==domain||seen.has(owner))continue
      seen.add(owner)
      if(!covered.has(owner)||assign(covered.get(owner),seen)){
        covered.set(owner,domain)
        return true
      }
    }
    return false
  }
  need(domains.every(d=>assign(d,new Set())),'MISSING_PROPOSALS')
}
function proof(b,t,s){
  const e=b.evidence.find(e=>e.evidenceId===s.evidenceId)
  need(e?.kind==='result'&&e.taskId===t.taskId&&e.stepId===s.stepId&&e.attemptId===s.activeAttemptId&&
    e.sha256===s.resultHash&&digest(e.body)===e.sha256,'STALE_SUBMISSION')
  return e.sha256
}
function proposals(b,t,rev){
  const steps=b.steps.filter(s=>s.taskId===t.taskId&&s.planRev===rev&&s.mode==='proposal')
  const plan=b.steps.find(s=>s.taskId===t.taskId&&s.planRev===rev&&s.kind==='plan'&&s.state==='succeeded')
  need(plan?.proposalIds&&digest(plan.proposalIds)===digest(steps.map(s=>s.stepId)),'MISSING_PROPOSALS')
  need(t.proposals.filter(p=>p.planRev===rev&&steps.some(s=>s.stepId===p.stepId)).length===steps.length,'MISSING_PROPOSALS')
  coverage(t,steps.map(s=>({owner:s.ownerId,domain:s.domain})))
  return digest(steps.map(s=>{
    const row=t.proposals.find(p=>p.stepId===s.stepId)
    need(s.state===(rev===t.planRev?'succeeded':'superseded')&&row?.planRev===rev&&
      row.author===s.ownerId&&row.evidenceId===s.evidenceId,'MISSING_PROPOSALS')
    const a=b.attempts.find(x=>x.attemptId===s.activeAttemptId)
    need(a?.status==='succeeded'&&a.proposalHash===design.proposalFingerprint(b,t,s,row),'STALE_SUBMISSION')
    return [row,s.domain,s.bindingRev,s.resultHash]
  }))
}
// A resolution of a filename change alone never signs off a design.
function designHash(b,t){
  if(!t.designPending||conditions.isChange(t.hold))return
  const rows=b.steps.filter(x=>x.taskId===t.taskId&&x.planRev===t.planRev&&x.mode==='proposal')
  if(rows.length&&!rows.some(x=>x.state==='blocked'))return proposals(b,t,t.planRev)
}
function designRequest(b,t){
  const hash=designHash(b,t)
  if(hash)design.checkPending(b,t,hash)
  return design.request(t,hash)
}
function confirmation(b,t,x){
  const h=t.hold
  need(t.designPending&&!t.contractFrozen&&h.kind==='design'&&t.contractHash===digest([t.briefId,fields(t)]),'STALE_REVISION')
  goal(b,t)
  const request=designRequest(b,t)
  need(request&&h.planRev===t.planRev&&h.proposalHash===request.proposalHash,'STALE_REVISION')
  need(require('./intervention').affirmative(x.text,true)||x.text===h.instruction,'INVALID_INPUT','请按当前提示明确确认本版设计')
  return digest(h)
}
function resolution(b,t){
  return digest([t.contractHash,t.hold,t.pending,designHash(b,t),t.briefId&&conditions.current(b,t)])
}
function validate(b,t,s,packet){
  if(t.question)return
  require('./plan-history').validate(b,t)
  goal(b,t)
  if(s?.kind==='resolve')conditions.pending(b,t,true)
  if(s?.kind==='brief'||s?.kind==='resolve'&&!t.briefId){
    // A blocked brief can be clarified, but the resolution must generate
    // another brief before planning. It cannot establish an empty contract.
    need(!t.briefId&&!t.contractHash,'STALE_SUBMISSION')
  }else{
    const brief=b.steps.find(x=>x.stepId===t.briefId&&x.taskId===t.taskId)
    need(brief?.kind==='brief'&&brief.state==='succeeded'&&t.contractHash===digest([t.briefId,fields(t)]),'STALE_SUBMISSION')
    proof(b,t,brief)
    const basis=conditions.current(b,t)
    if(!t.designPending){
      const required=basis.status!=='none'||brief.designRequired||b.steps.some(x=>x.taskId===t.taskId&&x.proposalIds)
      const final=t.decisions.findLast(d=>d.design)
      if(required)need(final&&t.contractFrozen,'MISSING_PROPOSALS')
      if(final)design.verify(b,t,final,proposals(b,t,final.fromPlanRev))
    }
    if(s?.kind==='resolve'){
      const request=designRequest(b,t)
      if(t.hold?.kind==='design')need(request&&t.hold.confirmation,'STALE_SUBMISSION')
      if(packet)need(digest([request,request&&basis])===digest([packet.designRequest,packet.designConditions]),'STALE_SUBMISSION')
    }
    if(t.designPending)need(s&&(['plan','resolve'].includes(s.kind)||s.mode==='proposal'||t.l2&&s.l2Mail),'MISSING_PROPOSALS')
  }
  if(packet){
    const expected=fields(t)
    need(digest(expected)===digest(Object.fromEntries(Object.keys(expected).map(k=>[k,packet[k]]))),'STALE_SUBMISSION')
    if(s.kind==='resolve')need(digest(packet.pending)===digest(t.pending),'STALE_SUBMISSION')
  }
}
module.exports={establish,fields,requestText,seal,minimum,coverage,designHash,designRequest,confirmation,resolution,validate}
