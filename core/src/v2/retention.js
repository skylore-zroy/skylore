'use strict'
const {digest,need}=require('./common')

// Free text is not a general-purpose authorization language. Every part of
// each field must fit a supported positive or neutral statement. Never strip
// an unknown prefix, suffix, condition or qualifier to obtain a match.
const scope=/^(?:确认|保持|保留|沿用)原(?:工作|范围|工作范围|分工)$/u
const unchanged=/^(?:原)?(?:工作范围|范围|接收目标|工作范围和接收目标|分工和验收)(?:不变|保持不变)$/u
const neutral=/^(?:(?:仅|只)?(?:更改|改变|调整|变更)(?:上游|输出|文件|数据|生产|接口)?(?:容器|格式)|(?:上游|输出|文件|数据|生产|接口)?(?:格式|容器)(?:更新|变化|调整|兼容|变更)|(?:上游|下游|接口|数据)兼容)$/u
const keyPattern='[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}'
const changed=new RegExp('^(?:仅|只)(?:(?:更改|改变|调整|变更)\\s*('+keyPattern+')|\\s*('+keyPattern+')\\s*(?:改用|更换为|采用)格式[一二三四五六七八九十0-9]+)$','u')
const named=new RegExp('^('+keyPattern+')\\s*的(?:任务、验收和|分工、验收和)?用户补充(?:全部|均)?(?:无条件)?(?:保持有效|继续有效|保留|沿用)$','u')
const explicit=/^(?:原分工、验收和|原任务、验收和|原)?用户补充(?:全部|均)?(?:无条件)?(?:保持有效|继续有效|保留|沿用)$/u
function parse(value){
  if(typeof value!=='string'||!value.trim()||value.length>2000)return
  const field={keys:[],changed:[],affirmed:false,scope:false}
  const parts=value.trim().replace(/[。.]$/u,'').split(/[。；;，,\n]/u)
  for(const part of parts){
    const clause=part.trim()
    if(neutral.test(clause)||unchanged.test(clause))continue
    if(scope.test(clause)){field.scope=true;continue}
    if(explicit.test(clause)){field.affirmed=true;continue}
    const change=changed.exec(clause)
    if(change){field.changed.push(change[1]||change[2]);continue}
    const claim=named.exec(clause)
    if(!claim||field.keys.includes(claim[1]))return
    field.keys.push(claim[1])
  }
  return field
}
function evaluate(body,d,basis){
  const {sources,allow}=basis
  if(!allow||!Array.isArray(sources)||!sources.length||d.answer!=null)return []
  const declaration=parse(d.decision),reason=parse(d.reason)
  // A short affirmative reply may echo a separate explicit retention decision.
  const echo=/^(?:保持|保留|沿用)[。.]?$/u.test(body)&&declaration?.scope
  const publicText=echo?declaration:parse(body)
  if(!declaration||!publicText||!reason)return []
  const structured=Object.hasOwn(d,'retainSupplements')
  const namedKeys=[declaration,publicText,reason].filter(x=>x.keys.length).map(x=>x.keys)
  const targets=structured?d.retainSupplements:sources.filter(s=>declaration.keys.includes(s.key)).map(s=>s.stepId)
  if(!Array.isArray(targets)||!targets.length||new Set(targets).size!==targets.length)return []
  const selected=sources.filter(s=>targets.includes(s.stepId))
  if(selected.length!==targets.length||new Set(selected.map(x=>x.key)).size!==selected.length)return []
  // An affirmative reason alone cannot turn a neutral decision into consent.
  // Typed retentions also support an explicit affirmation of the original scope.
  if(![declaration,publicText].some(x=>x.keys.length||x.affirmed||structured&&x.scope))return []
  if(namedKeys.some(keys=>keys.length!==selected.length||selected.some(s=>!keys.includes(s.key))))return []
  const fields=[declaration,publicText,reason]
  if(new Set(fields.flatMap(x=>x.changed)).size>1)return []
  for(const field of fields){
    if(field.changed.some(key=>!basis.keys.includes(key)||selected.some(s=>s.key===key)))return []
  }
  return selected.map(s=>s.stepId)
}

function capture(b,d,meta,previous,proof,allow,keys){
  const active=previous.filter(x=>!x.retired)
  const sources=[...new Map(active.map(({w})=>[w.stepId,{stepId:w.stepId,key:w.key}])).values()]
  // Do not silently turn malformed, duplicated or foreign entries into a
  // smaller valid declaration. Keep the original digest for audit only.
  const declared=Object.hasOwn(meta,'retainSupplements'),list=meta.retainSupplements
  const wellFormed=!declared||(Array.isArray(list)&&list.length>0&&new Set(list).size===list.length&&
    list.every(k=>sources.some(s=>s.stepId===k)))
  if(declared)d.retainSupplements=wellFormed?list.slice():[]
  const known=Object.keys(meta).every(k=>['decision','reason','retainSupplements','taskId'].includes(k)||
    ['changesGoal','changesAuthorization','changesPermissions'].includes(k)&&meta[k]===false)
  const message=proof&&b.messages.findLast(m=>m.attemptId===proof.attemptId&&m.channel==='answer'&&m.item==='main')
  const basis={version:1,sources,keys,allow:!!(allow&&wellFormed&&known&&proof&&message),
    messageId:message?.messageId,
    evidenceId:proof?.evidenceId,bodyHash:proof?.sha256,declarationHash:digest([declared,declared?list:null])}
  d.supplementBasis=basis
  basis.approved=evaluate(proof?.body,d,basis)
}

function authorized(b,t,d){
  const basis=d.supplementBasis
  if(!basis||!basis.evidenceId)return []
  const proof=b.evidence.find(e=>e.evidenceId===basis.evidenceId)
  const step=proof&&b.steps.find(s=>s.stepId===proof.stepId)
  const message=b.messages.find(m=>m.messageId===basis.messageId)
  need(basis.version===1&&proof?.kind==='result'&&proof.taskId===t.taskId&&
    step?.kind==='resolve'&&step.taskId===t.taskId&&step.ownerId===d.by&&step.planRev===d.fromPlanRev&&
    step.activeAttemptId===proof.attemptId&&step.evidenceId===proof.evidenceId&&step.resultHash===proof.sha256&&
    proof.sha256===basis.bodyHash&&digest(proof.body)===basis.bodyHash&&
    message?.sealed&&message.channel==='answer'&&message.senderId===d.by&&message.taskId===t.taskId&&
    message.attemptId===proof.attemptId&&message.stepId===step.stepId&&message.text===proof.body,'STALE_SUBMISSION')
  if(basis.allow){
    const declared=Object.hasOwn(d,'retainSupplements')
    need(basis.declarationHash===digest([declared,declared?d.retainSupplements:null]),'STALE_SUBMISSION')
  }
  const approved=evaluate(proof.body,d,basis)
  need(digest(approved)===digest(basis.approved||[]),'STALE_SUBMISSION')
  return approved
}
module.exports={capture,authorized,evaluate}
