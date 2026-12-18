'use strict'
// Offline fixture setup only, before a worker owns these temporary stores.
const {randomUUID,createHash}=require('node:crypto')
const {setTimeout:delay}=require('node:timers/promises')
const assert=require('node:assert/strict')
const {profiles}=require('../../src/l0/host-connection')
const {openProject}=require('../../src/l0/state')
const {policy,recover}=require('../../src/l0/host-recovery')
const {Host}=require('../../src/v2/host')
const {board,message,binding,now}=require('../../src/v2/common')
const flow=require('../../src/v2/flow')
const caller=require('../../src/l2/caller')
const dispatch=require('../../src/l2/dispatch')
const mail=require('../../src/l2/mail')

const providers=profiles(true)
function setup(root) {
  const projectId=randomUUID()
  const store=openProject({root,projectId,fixture:true,l2:true,profiles:providers})
  return {store,projectId}
}

function refFor(projectId) {
  return createHash('sha256').update(JSON.stringify(['CODEX_THREAD_ID',projectId,'demo-a'])).digest('hex')
}

function addPending(ctx,ref,count) {
  const {p,b}=ctx
  const lead=p.members.find(m=>m.id===p.leaderId)
  for(let i=0;i<count;i++){
    const text='离线任务 '+(b.tasks.length+1)
    const source=message(p,b,'user',text,{recipientIds:[p.leaderId],channel:'request'})
    const input={inboxId:randomUUID(),sourceMessageId:source.messageId,state:'received',
      text,intent:'new_task',memberId:lead.id,bindingRev:binding(p,lead),inboxRev:1,receivedAt:now()}
    b.inbox.push(input)
    flow.link(ctx,input)
    const t=b.tasks.at(-1)
    caller.begin(ctx,t,{ref,plan:'生成独立的看板分页数据'})
    flow.refresh(b,t)
  }
}

// Clone the actual in-flight store without affecting the scheduled work.
function activeOverflow(store,config,view,host,taskId) {
  const db=structuredClone(store.load())
  const ctx=board(db,config.projectId,false)
  addPending(ctx,refFor(config.projectId),61)
  const summary=require('../../src/l0/host-view').summary(db,config,view.viewId,false)
  const full=require('../../src/v2/host').snapshot(ctx,host.env(config.projectId,view),providers)
  const {items}=require('../../src/v2/records').progress(full)
  assert.equal(summary.tasks.length,60)
  assert.ok(!summary.tasks.some(t=>t.taskId===taskId))
  assert.ok(summary.attempts.some(a=>a.taskId===taskId&&a.state==='started'))
  assert.equal(items.length,62)
  assert.ok(items.find(t=>t.taskId===taskId).steps.some(s=>s.state==='running'))
  console.log('in-memory projections',JSON.stringify({earlyRunning:true,summaryHasEarly:false,attemptsHasEarly:true,progress:items.length}))
}

function overflow(root) {
  const {store,projectId}=setup(root)
  const ref=refFor(projectId)
  const ids=store.change(db=>{
    const ctx=board(db,projectId,false),{p,b}=ctx
    addPending(ctx,ref,62)
    // No execution permit. The oldest task is still pending and the local inbox stays unread.
    const task=b.tasks[0]
    for(let i=0;i<25;i++){
      dispatch.send(ctx,task,{key:'sample-'+i,from:'user',to:p.leaderId,type:'consult',text:'样例来信 '+(i+1)})
    }
    for(let i=0;i<61;i++){
      mail.note(ctx,task,{id:'note-'+i,operation:'alert',text:'离线诊断 '+(i+1)})
    }
    return b.tasks.map(t=>t.taskId)
  })
  return {projectId,ids}
}

// The real scheduler performs a revise → rework → pass cycle using only a local result function.
async function scenario(root,outage=false) {
  const {store,projectId}=setup(root)
  const config={root,projectId,workerEpoch:1,instanceId:randomUUID()}
  const view={projectId,viewId:randomUUID(),workspace:'fixture',valid:()=>true}
  const errors=[],calls=[]
  const host=new Host(store,{
    ...policy(config,providers,view.workspace),profiles:()=>providers,trusted:()=>true,
    changed(){},error:e=>{if(!outage||e.code!=='FIXTURE_LOST')errors.push(e)},
    async execute({s,t},api){
      api.prepare()
      api.dispatch(null)
      api.activity()
      calls.push(s.kind)
      if(outage&&s.kind==='work'){
        activeOverflow(store,config,view,host,t.taskId)
        throw Object.assign(Error('fixture'),{code:'FIXTURE_LOST'})
      }
      const meta={
        plan:{jobs:[{key:'列表',to:'工程师',task:'实现列表',acceptance:'可显示空状态',dependsOn:[],writes:[],environments:[]}]},
        delivery:s.l2Review?.stage==='repair'?{action:'rework',affected:['列表']}:{action:'submit'},
        review:t.submissions.length===1?{submissionId:s.submissionId,verdict:'revise',affected:['列表']}
          :{submissionId:s.submissionId,verdict:'pass'},
        work:!s.continuation?{mail:{to:'delivery',text:'请确认范围'}}:{},
      }[s.kind]||{}
      return {text:'离线验证 '+s.kind,meta}
    }
  })
  try {
    recover(host,config,providers,view.workspace)
    const {p}=board(store.load(),projectId,false)
    const lead=p.members.find(m=>m.id===p.leaderId)
    const {taskId}=await host.request({v:2,type:'command',op:'inbox.submit',commandId:randomUUID(),
      projectId,viewId:view.viewId,payload:{intent:'new_task',startIntent:'explicit_action',text:'实现离线列表',
        memberId:lead.id,bindingRev:binding(p,lead),caller:{ref:refFor(projectId),plan:'沿用现有页面展示空状态',acceptance:['可显示空状态']}}},view)
    for(let i=0;i<500;i++){
      if(errors.length)throw errors[0]
      await delay(10)
      if(!host.scheduler.active.size&&!host.scheduler.busy)break
    }
    assert.deepEqual(errors,[])
    const {b}=board(store.load(),projectId,false),t=b.tasks[0]
    if(outage){
      assert.ok(b.steps.some(s=>s.state==='reconciling'))
      return {projectId,taskId}
    }
    assert.equal(t.phase,'delivery_ready',JSON.stringify({calls,phase:t.phase,reasons:b.attempts.map(a=>a.reason)}))
    assert.deepEqual(t.submissions.map(s=>s.verdict),['revise','pass'])
    assert.ok(t.submissions.every(s=>s.reviewStepId&&s.evidenceManifest.length))
    return {projectId,taskId}
  }finally{host.close()}
}
module.exports={overflow,scenario}
