'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {randomUUID:id}=require('node:crypto')
const wake=require('../../../src/l0/project-wake')

function rig(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'skylore-wake-'))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  const thread=id(),pid=id(),tid=id(),ref=wake.ref(pid,thread)
  const p={projectId:pid,workerEpoch:1,state:'ready',projectRev:1,tasks:[{taskId:tid,caller:{ref},phase:'executing'}]}
  const task={taskId:tid,caller:{ref},phase:'executing',planRev:1,steps:[],decisions:[],projectRequests:[]}
  const sent=[]
  const source=['CODEX_THREAD_ID',thread]
  wake.register(home,pid,task,source)
  const send=async(_home,target,text)=>{sent.push({target,text});return 'queued'}
  const open=(fn=send,read=async()=>task)=>new wake.Monitor(home,read,fn)
  return {p,task,home,pid,tid,thread,source,sent,open}
}

test('同一轮工作、审核和告警共用唤醒回执，兼容升级和进程重启',async t=>{
  const {p,task,home,pid,tid,sent,open}=rig(t)
  const initial={state:'failed',attemptId:id()}
  task.steps.push(initial)
  await open().scan([p])
  const incidentId=id()
  initial.incidentId=incidentId
  task.steps.push({state:'reconciling',incidentId,attemptId:id()},{state:'failed',incidentId,attemptId:id()})
  assert.equal(wake.events(task).length,1)
  await open().scan([p])
  task.steps.shift()
  await open().scan([p])
  assert.equal(sent.length,1)
  assert.equal(wake.report(home,pid,tid).latest.length,1)
  task.steps.push({state:'failed',incidentId:id(),attemptId:id()})
  await open().scan([p])
  await open().scan([p])
  assert.equal(sent.length,2)
})
test('进度、普通指令和来信、重试、已恢复异常、单项送审和退修不唤醒 Project',async t=>{
  const {p,task,sent,open}=rig(t)
  task.attempts=[{status:'unknown'}]
  task.reviews=[{verdict:'revise'},{verdict:'pass'}]
  task.projectRequests=['consult','reply','request','report'].map(kind=>({kind:'l2Project',letter:{kind}}))
  task.projectRequests.push({kind:'projectSync'})
  const monitor=open()
  for(const state of ['queued','running','waiting_dependency','blocked','paused','succeeded']){
    task.steps=[{stepId:id(),kind:'review',state}]
    p.projectRev++
    await monitor.scan([p])
  }
  assert.deepEqual(sent,[])
  assert.deepEqual(wake.events({...task,phase:'delivery_ready',result:''}),[])
  assert.deepEqual(wake.events({...task,caller:undefined,pendingDecision:true}),[])
  assert.deepEqual(wake.events({...task,paused:true,pendingDecision:true}),[])
})
test('只唤醒明确需要 Project 答复的团队咨询，隐藏正文并跨重启去重',async t=>{
  const {p,task,sent,open}=rig(t)
  const question={stepId:id(),stepRev:1,kind:'l2Project',letter:{kind:'consult',projectQuestion:true,text:'内部方案内容'}}
  task.projectRequests=[question]
  await open().scan([p])
  await open().scan([p])
  assert.equal(sent.length,1)
  assert.match(sent[0].text,/需要 Project 决策/)
  assert.doesNotMatch(sent[0].text,/内部方案内容/)
  question.letter.kind='reply'
  question.stepRev++
  await open().scan([p])
  assert.equal(sent.length,1)
})
test('一个真实故障仅唤醒一次，单独的决策和最终交付会再次唤醒，任务正文不注入',async t=>{
  const {p,task,sent,open,thread,home,pid,tid}=rig(t)
  const s={stepId:id(),attemptId:id(),state:'reconciling'}
  task.steps.push(s)
  await open().scan([p])
  s.state='failed'
  await open().scan([p])
  assert.equal(sent.length,1)
  task.projectRequests.push({stepId:id(),stepRev:2,kind:'projectRepair',question:'不可信正文'})
  await open().scan([p])
  assert.equal(sent.length,2)
  task.phase='delivery_ready'
  task.result='不可信正文'
  await open().scan([p])
  await open().scan([p])
  assert.equal(sent.length,3)
  for(const x of sent){
    assert.equal(x.target,thread)
    assert.ok(x.text.includes(pid)&&x.text.includes(tid))
    assert.doesNotMatch(x.text,/不可信正文/)
  }
  assert.deepEqual(wake.report(home,pid,tid).latest.map(r=>r.kind),['critical','decision','completed'])
})
test('只接受原始会话，目标不存在或来信属于其他任务时绝不猜测最近对话',async t=>{
  const {home,pid,p,task,thread,open,sent}=rig(t)
  for(const source of [undefined,['SKYLORE_CONVERSATION_ID',thread],['CODEX_THREAD_ID','name']])
    assert.throws(()=>wake.register(home,pid,task,source),{code:'CODEX_THREAD_REQUIRED'})
  assert.throws(()=>wake.register(home,pid,task,['CODEX_THREAD_ID',id()]),{code:'WRONG_CONVERSATION'})
  task.pendingDecision=true
  await open(undefined,async()=>({...task,taskId:id()})).scan([p])
  await open(undefined,async()=>({...task,caller:{ref:'elsewhere'}})).scan([p])
  assert.deepEqual(sent,[])
})
test('项目决策、换人、增员、用户裁决有稳定标识，执行进程崩溃只报一次',async t=>{
  const {p,task,sent,open}=rig(t)
  for(const props of [
    {pendingDecision:true,decisionId:id()},
    {rulings:[{id:id()}]},
    ...['staff','transfer'].map(op=>({decisions:[{op,challengeId:id()}]})),
    ...['decision','staff'].map(kind=>({projectRequests:[{kind:'l2Project',stepId:id(),letter:{kind}}]})),
    {projectRequests:[{kind:'resolve',stepId:id()}]}
  ]){
    const events=wake.events({...task,...props})
    assert.equal(events.length,1)
    assert.equal(events[0].kind,'decision')
    assert.deepEqual(events,wake.events({...task,...props}))
  }
  p.state='crashed'
  await open().scan([p])
  await open().scan([p])
  assert.equal(sent.length,1)
})
test('同一批决策只入队一次，回执不确定和重启都不重投',async t=>{
  const {p,task,sent,open,pid,tid,home}=rig(t)
  task.projectRequests.push({kind:'projectRepair',stepId:id()},{kind:'resolve',stepId:id()})
  let attempts=0
  const monitor=open(async()=>{attempts++;throw Error('ambiguous')})
  await monitor.scan([p])
  await open().scan([p])
  assert.equal(attempts,1)
  assert.deepEqual(sent,[])
  assert.deepEqual(wake.report(home,pid,tid).latest.map(r=>r.state),['unknown','unknown'])
})
test('队列接受后恢复失败单独标记，不回退到其他原生会话',async t=>{
  const {home,thread}=rig(t)
  const exe=path.join(home,'codex')
  const previous=process.env.PATH
  process.env.PATH=home+path.delimiter+previous
  t.after(()=>{process.env.PATH=previous})
  fs.writeFileSync(exe,'#!/bin/sh\n[ "$1" = queue ] && [ "$2" = --thread ] && [ "$3" = "'+thread+'" ] && [ "$4" = --message ] && [ "$5" = test ] && [ "$6" = --resume ] || exit 2\necho "warning: failed to resume" >&2\n',{mode:0o700})
  assert.equal(await wake.queue(home,thread,'test'),'queued_warning')
})
