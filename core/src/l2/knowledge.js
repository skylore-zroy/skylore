'use strict'
// Role knowledge lives in the project transaction. Text is reference data.
// An observation never changes a plan, marks a task done, or grants access.
const {board,digest,event,id,need,now,str}=require('../v2/common')
const {fields,publicText,secret}=require('../l0/state-files')
const kinds={fact:'事实',problem:'已知问题',tip:'经验',decision:'决策'}
const currentLimit=12
const key=s=>s.normalize('NFKC').replace(/\s+/gu,' ').trim().toLowerCase()
const usable=n=>!secret.test(n.topic)&&!secret.test(n.text)
function clean(value,n){
  const text=publicText(value,n).normalize('NFC').replace(/\s+/gu,' ').trim()
  need(text&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|<!--|-->|```/u.test(text),'INVALID_INPUT')
  need(!secret.test(text),'SENSITIVE_DATA')
  return text
}
function members(b,mid){
  return (b.l2Knowledge||[]).filter(n=>n.memberId===mid&&n.status!=='deprecated'&&usable(n))
}
function asNote(n){
  return {id:n.id,revision:n.revision,updatedAt:n.updatedAt,
    text:'['+kinds[n.kind]+' · '+n.topic+'] '+n.text}
}
function findMember(p,value){
  const names=p.members.filter(m=>m.id===value||m.name===value)
  need(names.length===1,'INVALID_TARGET')
  return names[0]
}
const namedTopic=(n,topic)=>[n.topic,...(n.aliases||[])].some(v=>key(v)===key(topic))
function trimCurrent(b,mid,keep){
  const rows=members(b,mid).filter(v=>v.status==='current'&&v!==keep)
  if(rows.length<currentLimit)return
  rows.sort((a,b)=>a.updatedAt.localeCompare(b.updatedAt))
  for(const v of rows.slice(0,rows.length-currentLimit+1)){
    v.status='archive';v.revision++;v.reason='按主题归档'
  }
}
// One current revision per topic. Similar wording is not proof that two
// different engineering decisions are interchangeable.
function save({p,b},mid,x,source,seen=[]){
  need(p.l2&&p.id===b.projectId&&p.members.some(m=>m.id===mid),'INVALID_TARGET')
  fields(x,['topic','kind','text','id','revision','reason','action','inputs'])
  const action=x.action??'put'
  need(['put','merge','archive','retire'].includes(action),'INVALID_INPUT')
  const old=members(b,mid)
  if(action==='merge'){
    // The author supplies the merged conclusion. Do not guess whether
    // similar descriptions of measurements are interchangeable.
    need(Array.isArray(x.inputs)&&x.inputs.length>=2&&x.inputs.length<=12&&
      new Set(x.inputs.map(v=>v?.id)).size===x.inputs.length&&!x.id&&!x.revision,'INVALID_INPUT')
    const inputs=x.inputs.map(ref=>{
      fields(ref,['id','revision'])
      const n=old.find(v=>v.id===ref.id)
      need(n&&n.revision===ref.revision,'MEMORY_CHANGED')
      if(source.by==='agent')need(n.source.by==='agent'&&seen.some(v=>v.id===n.id&&v.revision===n.revision),'MEMORY_CHANGED')
      return n
    })
    const topic=clean(x.topic,80),text=clean(x.text,1200),kind=x.kind??inputs[0].kind
    need(typeof kind==='string'&&Object.hasOwn(kinds,kind),'INVALID_INPUT')
    need(!old.some(n=>namedTopic(n,topic)&&!inputs.includes(n)),'TOPIC_EXISTS')
    const row={id:id(),memberId:mid,topic,kind,text,source,revision:1,status:'current',
      updatedAt:source.at,mergedFrom:inputs.map(({id,revision})=>({id,revision}))}
    for(const n of inputs)Object.assign(n,{status:'deprecated',revision:n.revision+1,
      reason:'已合并到 '+row.id,retiredAt:source.at,retiredBy:source})
    b.l2Knowledge.push(row)
    trimCurrent(b,mid,row)
    event(b,'l2.memory.merged',{memberId:mid,entryId:row.id,taskId:source.taskId,stepId:source.stepId})
    return row
  }
  need(!x.inputs,'INVALID_INPUT')
  const prior=x.id&&old.find(n=>n.id===x.id)
  if(action!=='put'||x.id!=null||x.revision!=null){
    need(prior&&x.revision===prior.revision,'MEMORY_CHANGED')
    if(source.by==='agent')need(prior.source.by==='agent'&&
      seen.some(v=>v.id===prior.id&&v.revision===prior.revision),'MEMORY_CHANGED')
  }
  const at=source.at
  let row
  if(action==='put'){
    const topic=clean(x.topic,80),text=clean(x.text,1200),kind=x.kind??'fact'
    need(typeof kind==='string'&&Object.hasOwn(kinds,kind),'INVALID_INPUT')
    const named=old.find(n=>namedTopic(n,topic))
    if(named&&named.text===text&&named.kind===kind&&(!prior||prior===named))return named
    need(!named||named===prior,'TOPIC_EXISTS')
    // Match the full conclusion exactly, including versions, signs and case.
    // A bilingual topic match may add an alias but cannot rewrite a fact.
    if(!prior){
      const candidate={id:'incoming',topic,text,kind,memberId:mid,status:'current',updatedAt:at}
      const same=old.find(n=>n.kind===kind&&n.text===text&&n.source.by===source.by&&
        (n.aliases?.length||0)<8&&require('./curation').suggest([n,candidate]).length)
      if(same){
        ;(same.aliases??=[]).push(topic)
        ;(same.aliasSources??=[]).push(source)
        event(b,'l2.memory.deduplicated',{memberId:mid,entryId:same.id,taskId:source.taskId,stepId:source.stepId})
        return same
      }
    }
    row={id:prior?.id||id(),memberId:mid,topic,kind,text,revision:(prior?.revision||0)+1,
      status:'current',source,updatedAt:at}
    const all=b.l2Knowledge??=[]
    if(prior){
      // Retain the exact prior source and content in a separate historical entry.
      all.push({...prior,id:id(),originalId:prior.id,status:'deprecated',reason:'已被新版替代',
        retiredAt:at,retiredBy:source})
      delete prior.aliases;delete prior.aliasSources;delete prior.reason;delete prior.mergedFrom
      Object.assign(prior,row)
    }else all.push(row)
    // The live view is deliberately small. Older facts remain searchable.
    trimCurrent(b,mid,prior||row)
  }else{
    const reason=clean(x.reason,180)
    row=prior
    row.status=action==='archive'?'archive':'deprecated'
    row.revision++
    row.reason=reason
    if(row.status==='deprecated')Object.assign(row,{retiredBy:source,retiredAt:at})
  }
  event(b,'l2.memory.'+action,{memberId:mid,entryId:row.id,revision:row.revision,
    taskId:source.taskId,stepId:source.stepId})
  return row
}
// Read only this member's matching knowledge. A normal task gets at most
// three small notes. Native fresh/handoff sessions select their own sources.
function recall(b,mid,query){
  const rows=members(b,mid)
  if(!rows.length)return []
  const q=key(query).slice(0,4096)
  const terms=new Set(q.match(/[a-z0-9_-]{2,}/gu)||[])
  for(const pair of q.matchAll(/(?=([\u3400-\u9fff]{2}))/gu))terms.add(pair[1])
  const score=n=>{
    const topics=[n.topic,...(n.aliases||[])].map(key)
    if(topics.some(x=>q.includes(x)))return 1000
    const topic=topics.join(' '),body=key(n.text)
    let hits=0
    for(const term of terms){
      if(topic.includes(term))hits+=4
      else if(body.includes(term))hits++
    }
    return hits
  }
  const candidates=rows.map(n=>({n,hits:score(n)}))
    .filter(({n,hits})=>hits>0||n.status==='current'&&n.kind==='fact'&&n.text.length<=120)
    .sort((a,b)=>b.hits-a.hits||b.n.updatedAt.localeCompare(a.n.updatedAt))
  const notes=[]
  let budget=1800
  for(const {n} of candidates){
    const note=asNote(n)
    const length=JSON.stringify(note).length
    if(length>budget)continue
    notes.push(note);budget-=length
    if(notes.length===3)break
  }
  return notes
}
// The result adapter calls this only after contractual checks succeed.
// Invalid optional notes are audited and skipped without rejecting the work.
function capture(ctx,t,s,a,meta){
  const {b}=ctx
  if(s.l2Mail||s.state!=='succeeded'||a.status!=='succeeded'||a.deliveryState!=='acknowledged'||
    !s.evidenceId||s.evidenceId!==a.resultRef||s.activeAttemptId!==a.attemptId||s.taskId!==t.taskId)return
  const row=b.evidence.find(v=>v.evidenceId===a.resultRef&&v.kind==='result'&&
    v.taskId===t.taskId&&v.stepId===s.stepId&&v.attemptId===a.attemptId)
  if(!row||digest(row.body)!==row.sha256)return
  const parsed=require('./curation').extract(row.body)
  meta={...parsed,...meta}
  const source={by:'agent',taskId:t.taskId,stepId:s.stepId,attemptId:a.attemptId,
    evidenceId:s.evidenceId,at:a.finishedAt}
  const skip=kind=>event(b,'l2.memory.skipped',{taskId:t.taskId,stepId:s.stepId,kindOfNote:kind})
  if(meta.checkpoint!=null){
    try{
      fields(meta.checkpoint,['progress','next'])
      const {progress,next}=meta.checkpoint
      s.l2Checkpoint={progress:clean(progress,180),...(next?{next:clean(next,180)}:{}),attemptId:a.attemptId}
    }catch{skip('checkpoint')}
  }
  if(meta.memory!=null){
    try{save(ctx,s.ownerId,meta.memory,source,a.l2NotesSeen)}
    catch{skip('memory')}
  }
}
function request({op,payload,projectId,store,commandId}){
  const handle=db=>{
    const ctx=board(db,projectId,false),{p,b}=ctx
    need(p.l2,'L2_NOT_ENABLED')
    const {member,...x}=payload
    const m=findMember(p,str(member,160))
    if(op==='l2.recall'){
      fields(x,['query','history','offset'])
      const query=x.query?key(clean(x.query,240)):'',offset=x.offset??0
      need(Number.isSafeInteger(offset)&&offset>=0,'INVALID_OFFSET')
      const rows=(b.l2Knowledge||[]).filter(n=>n.memberId===m.id&&usable(n)&&
        (x.history===true?n.status==='deprecated':n.status!=='deprecated')&&
        (!query||key([n.topic,...(n.aliases||[]),n.text].join(' ')).includes(query)))
        .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))
      const suggestions=x.history?[]:require('./curation').suggest(rows)
      return {memberId:m.id,total:rows.length,entries:rows.slice(offset,offset+12),suggestions}
    }
    need(op==='l2.remember','UNSUPPORTED_OPERATION')
    const hash=digest([op,projectId,payload]),known=b.l0Commands.find(c=>c.commandId===commandId)
    if(known){need(hash===known.hash,'ID_REUSE');return known.result}
    need(!b.commands.some(c=>c.id===commandId),'ID_REUSE')
    const n=save(ctx,m.id,x,{by:'user',at:now()})
    const result={committed:true,commandId,memberId:m.id,id:n.id,revision:n.revision,status:n.status}
    b.l0Commands.push({commandId,hash,result})
    return result
  }
  return op==='l2.recall'?handle(store.load()):store.change(handle)
}
module.exports={request,save,recall,capture,members,asNote}
