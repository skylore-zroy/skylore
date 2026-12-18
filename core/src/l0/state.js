'use strict'
// The supervisor owns the lifetime lock. A worker is the only writer for its project.
// The global service alone writes the template registry and isolated import area.
const fs=require('node:fs'),path=require('node:path')
const {Store}=require('../store')
const core=require('../core')
const {id,need,str,one,digest,board,event,binding,fail}=require('../v2/common')
const {fields,privateDir,checkedFile,writeJSON,readJSON,publicText}=require('./state-files')
const sessions=require('./state-sessions')

const defaults=[
  ['project','Project Lead','agent'],['delivery','Delivery Lead','planner'],
  ['review','独立审核','review'],['工程师','工程实现与自测','worker']
]
function projectIdentity(root){
  const real=fs.realpathSync(root),dir=path.join(real,'.skylore')
  if(!fs.lstatSync(dir,{throwIfNoEntry:false}))return null
  privateDir(dir)
  const file=path.join(dir,'team-v2.json'),old=path.join(dir,'team-v1.json')
  need(!checkedFile(file+'.lock'),'BUSY')
  need(!checkedFile(old),'HANDOVER_REQUIRED')
  const checkpoint=checkedFile(file),journal=checkedFile(file+'.journal'),guard=checkedFile(old+'.lock')
  if(!checkpoint){
    need(!journal&&!guard,'RECONCILE_REQUIRED')
    return null
  }
  need(journal&&guard,'HANDOVER_REQUIRED')
  const db=Store.read(dir),p=db.projects[0]
  need(db.authority&&db.l0?.version===1&&typeof db.l0.fixture==='boolean'&&p?.l0===true&&
    db.projects.length===1&&p.root===real&&db.boards.length===1&&db.boards[0].projectId===p.id&&
    !db.connections.length,'HANDOVER_REQUIRED')
  return {projectId:p.id,name:p.name,fixture:db.l0.fixture,workerEpoch:db.boards[0].l0Worker?.workerEpoch||0}
}
function openProject({root,projectId,name,fixture=false,profiles,expectStore=false,l2=false}){
  str(projectId,160)
  need(typeof fixture==='boolean','INVALID_INPUT')
  const real=fs.realpathSync(root),dir=privateDir(path.join(real,'.skylore'),!expectStore)
  const info=projectIdentity(real)
  need(!expectStore||info,'STORE_MISSING')
  if(info){
    need(info.projectId===projectId,'PROJECT_MISMATCH')
    need(info.fixture===fixture,'MODE_MISMATCH')
    return new Store(dir,{lazy:true})
  }
  name=publicText(name||path.basename(real),48)
  const provider=sessions.defaultProvider(profiles,fixture)
  const store=new Store(dir,{lazy:true})
  store.change(db=>{
    need(!db.projects.length&&!db.boards.length&&!db.connections.length&&db.revision===0,'PROJECT_MISMATCH')
    db.authority=store.authority()
    db.l0={version:1,fixture}
    const p=core.newProject(db,name,real)
    p.id=projectId;p.l0=true
    if(l2)p.l2=true
    const {b}=board(db,p.id)
    b.l0Commands=[]
    for(const [name,role,template] of defaults){
      const m=core.putMember(p,{name,role,template,provider:provider.id,binding:'new'},profiles)
      sessions.initialize(p,m,provider)
    }
    event(b,'project.created')
  })
  return store
}

function validateTemplate(t){
  fields(t,['templateId','revision','name','role','rules'])
  str(t.templateId,160)
  need(Number.isSafeInteger(t.revision)&&t.revision>0,'INVALID_TEMPLATE')
  publicText(t.name,24);publicText(t.role,48);publicText(t.rules,3500,true)
  return t
}
function registry(home){
  const file=path.join(privateDir(home),'templates.json')
  const data=readJSON(file)??{version:1,templates:[],receipts:[]}
  need(data.version===1&&Array.isArray(data.templates)&&Array.isArray(data.receipts),'INVALID_REGISTRY')
  data.templates.forEach(validateTemplate)
  return {file,data}
}
function replay(receipts,commandId,hash){
  publicText(commandId,160)
  const prior=receipts.find(c=>c.commandId===commandId)
  need(!prior||prior.hash===hash,'ID_REUSE')
  return prior?.result
}
function globalOp({home,op,payload={},commandId}){
  if(op==='import.inspect'||op==='import.stage')
    return require('./state-import').run({home,op,payload,commandId})
  const {file,data}=registry(home)
  if(op==='templates.list'){
    fields(payload,[])
    return {templates:data.templates}
  }
  need(op==='templates.save','UNSUPPORTED')
  fields(payload,['templateId','expectedRevision','name','role','rules'])
  const hash=digest([op,payload]),prior=replay(data.receipts,commandId,hash)
  if(prior)return prior
  const {templateId,expectedRevision=0}=payload
  const old=templateId===undefined?null:one(data.templates,'templateId',str(templateId,160))
  need(expectedRevision===(old?.revision||0),'STALE_REVISION')
  const result=validateTemplate({templateId:old?.templateId||id(),revision:expectedRevision+1,
    name:publicText(payload.name,24),role:publicText(payload.role,48),rules:publicText(payload.rules??'',3500,true)})
  if(old)data.templates[data.templates.indexOf(old)]=result
  else data.templates.push(result)
  data.receipts.push({commandId,hash,result})
  writeJSON(file,data)
  return result
}
function instantiate({p,b},home,x,profiles,fixture){
  fields(x,['templateId','revision','name','role','providerId','model'])
  const t=one(registry(home).data.templates,'templateId',str(x.templateId,160))
  need(x.revision===t.revision,'STALE_REVISION')
  const name=publicText(x.name??t.name,24),role=publicText(x.role??t.role,48)
  need(!p.members.some(m=>m.name===name),'NAME_CONFLICT')
  const providerId=x.providerId??sessions.defaultProvider(profiles,fixture).id
  const {provider,model}=sessions.resolve(profiles,fixture,providerId,x.model)
  const assessment=p.l2?require('../l2/roles').assess(p,{name,role}):null
  const m=core.putMember(p,{name,role,rules:t.rules,provider:provider.id,codexModel:model,binding:'new',template:'worker'},profiles)
  m.templateSource={templateId:t.templateId,revision:t.revision}
  sessions.initialize(p,m,provider)
  event(b,'member.added',{memberId:m.id})
  return {...m.templateSource,memberId:m.id,mailboxId:m.mailboxId,...sessions.pin(p,m),bindingRev:binding(p,m),
    ...(assessment?{assessment}:{})}
}
function changeRole({p,b},x){
  fields(x,['memberId','expectedBindingRev','role'])
  const m=one(p.members,'id',str(x.memberId,160))
  const role=publicText(x.role,48)
  need(binding(p,m)===x.expectedBindingRev,'BINDING_CHANGED')
  if(m.role!==role){
    // The role is part of the v2 binding digest. Keep it stable for every
    // plan that may still assign, retry or reconcile a step for this member.
    const open=b.steps.filter(s=>!['succeeded','terminated','superseded'].includes(s.state)||
      s.awaitingRelease||s.pausePending)
    need(!open.some(s=>s.ownerId===m.id||s.alternates?.includes(m.id)),'BUSY')
    const pending=new Set(open.map(s=>s.taskId))
    need(!b.tasks.some(t=>!t.question&&t.roster?.some(r=>r.id===m.id)&&
      !['answered','delivery_ready','delivered'].includes(t.phase)&&
      (pending.has(t.taskId)||t.hold||t.paused||!b.steps.some(s=>s.taskId===t.taskId&&s.state==='terminated'))),'BUSY')
    m.role=role
    event(b,'member.role.changed',{memberId:m.id})
  }
  return {memberId:m.id,role:m.role,bindingRev:binding(p,m)}
}
function projectOp({store,home,projectId,fixture=false,profiles,op,payload={},commandId}){
  const write=['instances.add','sessions.commit','templates.instantiate','members.role'].includes(op)
  const run=db=>{
    const ctx=board(db,projectId,false),{p,b}=ctx
    need(p.l0&&db.l0?.fixture===fixture,'MODE_MISMATCH')
    if(op==='command.read'){
      const row=b.l0Commands.find(x=>x.commandId===payload.commandId)
      return row?{commandId:row.commandId,committed:true,receipt:row.result}:{commandId:payload.commandId,committed:'unknown'}
    }
    const hash=digest([projectId,op,payload])
    if(write){
      const prior=replay(b.l0Commands,commandId,hash)
      if(prior)return prior
      need(!b.commands.some(x=>x.id===commandId),'ID_REUSE')
    }
    let result
    if(op==='templates.instantiate')result=instantiate(ctx,home,payload,profiles,fixture)
    else if(op==='instances.add')result=require('./instances').add(ctx,payload,commandId,profiles)
    else if(op==='members.role')result=changeRole(ctx,payload)
    else if(['sessions.list','sessions.preview','sessions.commit'].includes(op))
      result=sessions.operation(ctx,{op,payload,commandId,profiles,fixture})
    else fail('UNSUPPORTED')
    if(write)b.l0Commands.push({commandId,hash,result})
    return result
  }
  return write?store.change(run):run(store.load())
}
module.exports={projectIdentity,openProject,globalOp,projectOp,pin:sessions.pin,routed:sessions.routed,
  notes:sessions.notes,nativeSource:sessions.nativeSource,nativeProof:sessions.nativeProof}
