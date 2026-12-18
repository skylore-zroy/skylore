'use strict'

// This module runs only in the worker-guard fork. No editor, extension
// activation, external discovery requests or shell are needed for boot.
const fs=require('node:fs'),path=require('node:path')
const {setTimeout:delay}=require('node:timers/promises')
const {Host}=require('../v2/host')
const {board,digest,id,need,now,str}=require('../v2/common')
const {fields,secret}=require('./state-files')
const {privateDir,codeOf}=require('./local')
const state=require('./state')
const {policy,recover}=require('./host-recovery')
const {Reservations}=require('./host-reservations')
const {Approvals}=require('./host-approval')
const {profiles,connection,accessPolicy}=require('./host-connection')
const {summary,taskRead}=require('./host-view')

const writable=new Set(['inbox.submit','inbox.resolve','task.pause','task.resume','task.continue',
  'step.pause','step.continue','step.interrupt','step.terminate','step.restart','decision.answer',
  'attempt.reconcile','member.rename','memory.put','memory.revoke','draft.save','selection.save'])
const outputKeys=['commandId','projectId','taskId','memberId','inboxId','state','planRev','stepId','stepRev',
  'sourceMessageId','bindingRev','paused','startDisposition','deferred','draftId','draftRev','controlId',
  'revision','id','correctionId','acceptedDraftRev','conflict','alias']
const receipt=result=>({committed:true,...Object.fromEntries(outputKeys.filter(k=>result[k]!==undefined).map(k=>[k,result[k]]))})
function send(message,done){
  if(process.connected){
    try{process.send(message,err=>{done?.();if(err)shutdown()});return}catch{}
  }
  done?.()
}
function identity(dir){
  const st=fs.lstatSync(dir,{bigint:true})
  need(st.isDirectory()&&fs.realpathSync.native(dir)===dir,'PROJECT_CHANGED')
  return [st.dev,st.ino].join(':')
}
function init(config){
  const {projectId,workerEpoch,root,name,home,instanceId,fixture}=config
  str(projectId,160);str(instanceId,160)
  need(typeof fixture==='boolean'&&Number.isSafeInteger(workerEpoch)&&workerEpoch>0,'INVALID_INIT')
  need(process.argv[2]===root&&process.env.SKYLORE_HOME===home&&privateDir(home,false)===home,'PROJECT_MISMATCH')
  const dir=path.join(root,'.skylore')
  const owner=identity(root),disk=identity(dir)
  const trusted=pid=>{
    try{return pid===projectId&&identity(root)===owner&&identity(dir)===disk}catch{return false}
  }
  const folderOpen=folder=>folder===root&&trusted(projectId)
  const list=profiles(fixture)
  const executionAccess=accessPolicy(config)
  const params={root,projectId,name,fixture,home,profiles:list,expectStore:!!config.expectStore,l2:!!config.l2}
  const store=state.openProject(params)
  const workspace=digest(['skylore.l0',projectId,root,owner,disk])
  const view={viewId:id(),projectId,workspace,valid:()=>!draining}
  let fault,bridge
  const status=()=>{
    need(trusted(projectId),'PROJECT_CHANGED')
    const db=store.load(),{b}=board(db,projectId,false)
    reservations.sync(b)
    const decisions=b.tasks.filter(t=>t.l2).flatMap(t=>require('../l2/service').pending(board(db,projectId,false),t))
    return {...summary(db,config,view.viewId,draining,m=>executionAccess(db.projects[0],m,list.find(v=>v.id===m.provider))),approvals:approvals.list().concat(decisions),l2:!!db.projects[0].l2,
      blockedRoutes:[...reservations.blocked.values()],...(fault?{fault}:{}),
      ...(bridge?.fault?{workspaceWarning:bridge.fault}:{})}
  }
  let lastApproval=0,approving=false
  const capacitySince=()=>approvals.list().length?Date.now():lastApproval
  function changed(){
    const pending=approvals.list().length>0
    if(approving||pending)lastApproval=Date.now()
    approving=pending
    try{send({type:'status',status:status()});bridge?.schedule()}catch(e){fatal(e)}
  }
  const children=new Set()
  function onChild(child){
    children.add(child)
    child.once('close',()=>children.delete(child))
  }
  const approvals=new Approvals(changed,fixture?null:(s,a,session,evidence)=>{
    need(trusted(projectId)&&!draining,'PROJECT_CHANGED')
    const ctx=require('./host-recovery').route(board(store.load(),projectId,false),s.taskId)
    return require('./dsh-receipt').recover(ctx,s.stepId,a.attemptId,session,evidence)
  },fixture?null:(s,a,evidence)=>{
    need(trusted(projectId)&&!draining,'PROJECT_CHANGED')
    const ctx=require('./host-recovery').route(board(store.load(),projectId,false),s.taskId)
    return require('./claude-receipt').recover(ctx,s.stepId,a.attemptId,evidence)
  })
  const reservations=new Reservations(send,()=>host.scheduler.kick(),state.nativeSource,changed)
  const tmp=fs.mkdtempSync(path.join(home,'batch-'))
  const execute=connection(config,{executionAccess,dir:tmp,confirm:approvals.confirm,folderOpen,onChild})
  const host=new Host(store,{...policy(config,list,workspace,capacitySince),trusted,folderOpen,profiles:()=>list,
    execute,executionAccess,changed,confirm:approvals.confirm,verify:approvals.verify,verifyIssue:approvals.verifyIssue,
    directAnswer:true,reservations,error(e){fault=codeOf(e)}})
  recover(host,config,list,workspace)
  reservations.sync(board(store.load(),projectId,false).b,true)
  if(board(store.load(),projectId,false).p.l2){
    bridge=require('../l2/bridge').create({root,projectId,store,host,trusted,changed})
    bridge.update(true)
  }

  async function request({op,payload={},commandId}){
    need(!draining,'STOPPING')
    need(trusted(projectId),'PROJECT_CHANGED')
    if(op==='status.read')return status()
    if(op==='instances.list'){
      const {members,asOf,approvals:pending}=status()
      const {p,b}=board(store.load(),projectId,false)
      const instanceCapacity=pending.length?[]:require('../v2/capacity').capacity(p,b,asOf,capacitySince())
      return {members,instanceCapacity,asOf}
    }
    if(op==='approval.list')return {approvals:status().approvals}
    need(!secret.test(JSON.stringify(payload)),'SENSITIVE_DATA')
    if(op==='approval.respond'){
      const request=status().approvals.find(x=>x.challengeId===payload.challengeId&&['staff','transfer'].includes(x.op))
      if(!request)return approvals.respond(payload)
      op='l2.decide'
      payload={taskId:request.taskId,id:request.challengeId,approve:payload.approve}
    }
    if(op==='l2.mine'){
      fields(payload,['ref'])
      need(typeof payload.ref==='string'&&/^[0-9a-f]{64}$/.test(payload.ref),'INVALID_INPUT')
      const {b}=board(store.load(),projectId,false)
      const tasks=b.tasks.filter(t=>t.caller?.ref===payload.ref)
      return {total:tasks.length,tasks:tasks.slice(-60).map(t=>({taskId:t.taskId,displayNo:t.displayNo,
        phase:t.phase,paused:!!t.paused,title:secret.test(t.title)?'[敏感内容已隐藏]':t.title}))}
    }
    if(op==='l2.assess'){
      fields(payload,['name','role','taskId'])
      need(bridge,'L2_NOT_ENABLED')
      const {p,b}=board(store.load(),projectId,false)
      const task=payload.taskId&&b.tasks.find(t=>t.taskId===payload.taskId)
      need(!payload.taskId||task?.l2,'NOT_FOUND')
      return require('../l2/roles').assess(p,{name:str(payload.name,24),role:str(payload.role,48)},task)
    }
    if(op==='l2.remember'||op==='l2.recall'){
      const result=require('../l2/knowledge').request({op,payload,projectId,store,commandId})
      if(op==='l2.remember'){bridge?.update(true);changed()}
      return result
    }
    if(op==='l2.startup'){
      fields(payload,['member'])
      need(bridge,'L2_NOT_ENABLED')
      return require('../l2/workspace').startup(path.join(dir,'agents'),board(store.load(),projectId,false),str(payload.member,160))
    }
    if(op==='l2.sync'){
      fields(payload,['taskId'])
      need(bridge,'L2_NOT_ENABLED')
      return bridge.sync(str(payload.taskId,160))
    }
    if(op.startsWith('l2.')){
      const reply=require('../l2/service').request({...params,store,host,op,payload,commandId})
      if(op!=='l2.read'&&op!=='l2.receipt')changed()
      return reply
    }
    if(op==='task.read')return taskRead(store.load(),projectId,str(payload.taskId,160),true)
    if(op==='task.command'){
      fields(payload,['v','type','op','viewId','projectId','commandId','payload'])
      str(commandId,128)
      need(payload.commandId===commandId&&payload.projectId===projectId&&payload.viewId===view.viewId&&
        payload.v===2&&payload.type==='command','WRONG_VIEW')
      const {b}=board(store.load(),projectId,false)
      need(!b.l0Commands.some(c=>c.commandId===commandId),'ID_REUSE')
      if(payload.op==='project.open')return status()
      if(payload.op==='task.read')return taskRead(store.load(),projectId,payload.payload.taskId,true)
      if(payload.op==='progress.read')return host.request(payload,view)
      need(writable.has(payload.op),'UNSUPPORTED')
      return approvals.request(payload,async()=>receipt(await host.request(payload,view)))
    }
    if(op==='command.read'){
      const cid=str(payload.commandId,160)
      const original=await host.request({v:2,type:'command',projectId,viewId:view.viewId,commandId:id(),
        op:'command.read',payload:{commandId:cid}},view)
      if(original.status==='committed'){
        const accepted=receipt(original.receipt)
        return {...accepted,receipt:accepted}
      }
      const pending=approvals.list().find(x=>x.commandId===cid)
      if(pending)return {commandId:cid,committed:false,state:'pending_approval',challengeId:pending.challengeId}
    }
    const result=state.projectOp({...params,store,op,payload,commandId})
    if(op==='instances.add'){host.scheduler.kick();changed()}
    if(['templates.instantiate','members.role','sessions.commit'].includes(op))bridge?.schedule(true)
    return result
  }

  async function drain(){
    host.scheduler.stopClaiming()
    reservations.stop()
    approvals.close()
    changed()
    const grace=Date.now()+(fixture?700:10000)
    while(host.scheduler.active.size&&Date.now()<grace)await delay(25)
    // close aborts only our own active attempts and retains the original
    // reservations of attempts whose external effects have not been checked.
    host.close()
    const deadline=Date.now()+2500
    while((children.size||host.scheduler.active.size)&&Date.now()<deadline)await delay(25)
    for(const child of children)if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')
    const reap=Date.now()+1400
    while(children.size&&Date.now()<reap)await delay(20)
    need(!children.size&&trusted(projectId),'STOP_FAILED')
    store.change(db=>{
      const {b}=board(db,projectId,false)
      need(b.l0Worker.workerEpoch===workerEpoch,'OWNER_CHANGED')
      b.l0Worker.stoppedAt=now()
    })
    bridge?.close()
    fs.rmSync(tmp,{recursive:true,force:true})
    const last=status()
    return {type:'drained',workerEpoch,status:last,lastRevision:last.projectRev,pendingChecks:last.needsReconcile}
  }
  return {status,request,drain,reservations,storeIdentity:disk.replace(':','/')}
}

let runtime,draining=false,failed=false
function fatal(e){
  if(failed)return
  failed=true
  send({type:'fatal',error:codeOf(e)},()=>{if(!runtime)process.exit(1)})
  if(runtime)shutdown()
}
async function shutdown(){
  if(draining)return
  draining=true
  if(!runtime)return process.exit(0)
  try{
    const report=await runtime.drain()
    send(report,()=>process.exit(failed?1:0))
  }catch(e){
    send({type:'fatal',error:codeOf(e)},()=>process.exit(1))
  }
}
process.on('disconnect',shutdown)
process.on('SIGINT',shutdown)
process.on('SIGTERM',shutdown)
process.on('message',async msg=>{
  try{
    if(msg.type==='drain')return shutdown()
    if(msg.type==='init'){
      need(!runtime&&!failed&&!draining,'INVALID_INIT')
      runtime=init(msg)
      send({type:'ready',status:runtime.status(),storeIdentity:runtime.storeIdentity})
    }else if(msg.type==='request'){
      try{
        need(runtime,'NOT_READY')
        const data=await runtime.request(msg)
        send({type:'response',id:msg.id,ok:true,data,status:runtime.status()})
      }catch(e){send({type:'response',id:msg.id,ok:false,error:codeOf(e)})}
    }else if(!draining)runtime?.reservations.receive(msg)
  }catch(e){fatal(e)}
})
