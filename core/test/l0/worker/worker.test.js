'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict')
const {fork}=require('node:child_process')
const fs=require('node:fs'),path=require('node:path')
const {randomUUID:id}=require('node:crypto')
const {setTimeout:delay}=require('node:timers/promises')
const {Store}=require('../../../src/store')
// Each run owns its scratch directory, including when started outside npm.
const area=fs.realpathSync.native(require('node:os').tmpdir())
const guard=path.resolve(__dirname,'../../../src/l0/worker-guard.js')
const probe=path.resolve(__dirname,'probe.cjs')
const until=async(fn,name)=>{
  const deadline=Date.now()+9000
  while(Date.now()<deadline){
    const answer=await fn()
    if(answer)return answer
    await delay(15)
  }
  assert.fail('timeout waiting for '+name)
}

function project(t){
  fs.mkdirSync(area,{recursive:true,mode:0o700})
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(area,'isolated-')))
  const home=path.join(dir,'home'),root=path.join(dir,'project')
  for(const d of [home,root])fs.mkdirSync(d,{mode:0o700})
  const projectId=id(),inst=id(),slots=new Set()
  const committed=()=>Store.read(path.join(root,'.skylore')).boards[0]
  const calls=()=>{
    const file=path.join(home,'calls.jsonl')
    return fs.existsSync(file)?fs.readFileSync(file,'utf8').split('\n').slice(0,-1).map(s=>JSON.parse(s)):[]
  }
  let epoch=0,child,status,exited,ready,allow=true,deferred,drained
  const pending=new Map()
  function send(msg){child.send(msg)}
  async function start(phase='',ms=35){
    fs.rmSync(path.join(home,'barrier'),{force:true})
    ready=Promise.withResolvers()
    child=fork(guard,[root],{cwd:root,stdio:['ignore','ignore','inherit','ipc'],
      env:{HOME:home,CODEX_HOME:home,TMPDIR:home,SKYLORE_HOME:home,TEST_BARRIER:phase},
      execArgv:['--require',probe]})
    const proc=child
    exited=new Promise(resolve=>proc.once('exit',(code,signal)=>{
      child=null
      ready.reject(Error('worker exited '+code+' '+signal))
      resolve({code,signal})
    }))
    proc.on('message',msg=>{
      if(msg.status)status=msg.status
      if(msg.type==='fatal')ready.reject(Error(msg.error))
      if(msg.type==='ready')ready.resolve()
      if(msg.type==='drained')drained=msg
      if(msg.type==='response'){
        const req=pending.get(msg.id)
        if(msg.ok)req.resolve(msg.data)
        else req.reject(Error(msg.error))
        pending.delete(msg.id)
      }
      if(msg.type==='reserve'){
        if(allow)slots.add(msg.id)
        else deferred=msg.id
        send({type:'reserved',id:msg.id,ok:allow})
      }
      if(msg.type==='sync')for(const aid of slots)if(!msg.ids.includes(aid))slots.delete(aid)
      if(msg.type==='release')slots.delete(msg.id)
    })
    send({type:'init',projectId,root,home,instanceId:inst,name:'离线测试',workerEpoch:++epoch,fixture:true,fixtureDelayMs:ms})
    await ready.promise
  }
  async function stop(disconnect=false){
    if(!child)return
    drained=null
    if(disconnect)child.disconnect()
    else send({type:'drain'})
    const completion=await exited
    assert.equal(completion.code,0)
    if(!disconnect)assert.equal(drained.workerEpoch,epoch)
  }
  t.after(async()=>{
    if(child){child.kill('SIGKILL');await exited}
    fs.rmSync(dir,{force:true,recursive:true})
  })
  function rpc(op,payload={},commandId=id()){
    const req=Promise.withResolvers(),key=id()
    pending.set(key,req)
    send({type:'request',id:key,op,payload,commandId})
    return req.promise
  }
  function command(op,payload,commandId=id()){
    return rpc('task.command',{v:2,type:'command',projectId,viewId:status.viewId,commandId,op,payload},commandId)
  }
  function question(intent='question'){
    const m=status.members.find(m=>m.id===status.managerId)
    return {intent,memberId:m.id,bindingRev:m.bindingRev,text:intent==='question'?'离线核对':'请开始开发离线演练'}
  }
  async function killAt(phase){
    const file=path.join(home,'barrier')
    await until(()=>fs.existsSync(file),phase)
    const hit=JSON.parse(fs.readFileSync(file))
    assert.equal(hit.name,phase);assert.equal(hit.pid,child.pid)
    child.kill('SIGKILL')
    assert.equal((await exited).signal,'SIGKILL')
    return hit
  }
  return {start,stop,committed,question,command,rpc,slots,killAt,calls,status:()=>status,
    childPid:()=>fs.existsSync(path.join(home,'child.pid'))&&Number(fs.readFileSync(path.join(home,'child.pid'))),
    busy:()=>{allow=false},capacity:()=>{allow=true;send({type:'capacity'})},waiting:()=>deferred,
    read:taskId=>rpc('task.read',{taskId})}
}

for(const phase of ['claimed','preparing','dispatch','received','committed']){
  test('kill at '+phase+' and recover twice',{timeout:20000},async t=>{
    const p=project(t)
    await p.start(phase)
    const input=p.question(),cid=id()
    const {taskId}=await p.command('inbox.submit',input,cid)
    const hit=await p.killAt(phase)
    assert.equal(p.calls().length,['received','committed'].includes(phase)?1:0)
    const completed=['claimed','committed'].includes(phase)
    for(let i=0;i<2;i++){
      await p.start()
      if(completed)await until(async()=>(await p.read(taskId)).phase==='answered','answered')
      const snapshot=await p.read(taskId)
      assert.equal((await p.command('inbox.submit',input,cid)).taskId,taskId)
      assert.equal((await p.rpc('command.read',{commandId:cid})).receipt.taskId,taskId)
      assert.equal(snapshot.steps.length,1)
      assert.equal(snapshot.steps[0].state,completed?'succeeded':'reconciling')
      assert.equal(snapshot.attempts[0].attemptId,hit.attemptId)
      if(phase==='claimed'){
        assert.equal(snapshot.attempts[0].deliveryState,'not_sent')
        assert.equal(snapshot.attempts[1].retryOf,hit.attemptId)
        assert.equal(snapshot.attempts[0].deliveryId,snapshot.attempts[1].deliveryId)
        assert.notEqual(snapshot.attempts[0].attemptId,snapshot.attempts[1].attemptId)
      }else assert.equal(snapshot.attempts.length,1)
      if(completed)assert.match(snapshot.result,/离线测试连接/)
      await p.stop()
      assert.equal(p.slots.size,completed?0:1)
    }
    assert.equal(p.calls().length,['claimed','received','committed'].includes(phase)?1:0)
    assert.equal(p.committed().commands.length,1)
    t.diagnostic(JSON.stringify({phase,attempts:p.committed().attempts.length,externalCalls:p.calls().length,pending:p.slots.size}))
  })
}

test('new provider during a live turn keeps the old route, receipts and task identity',{timeout:18000},async t=>{
  const p=project(t)
  await p.start('',480)
  const original=p.question(),cid=id(),memberId=original.memberId
  const previous=await p.rpc('sessions.list',{memberId})
  const note=await p.command('memory.put',{layer:'member',memberId,text:'fixture-note 离线核对'})
  const first=await p.command('inbox.submit',original,cid)
  await until(()=>p.calls().length===1,'first request')
  const change=async(choice,from)=>{
    const payload={memberId,expectedRouteRev:from.routeRev,bindingRev:from.bindingRev,choice}
    const preview=await p.rpc('sessions.preview',payload)
    return p.rpc('sessions.commit',{...payload,previewHash:preview.previewHash})
  }
  const session=await change({action:'create',contextMode:'fresh',providerId:'fixtureB'},previous)
  assert.equal(session.pinnedAttempts.length,1)
  assert.equal(session.pinnedAttempts[0].sessionId,previous.currentSessionId)
  assert.deepEqual(await p.command('inbox.submit',original,cid),first)
  await assert.rejects(p.command('inbox.submit',{...original,text:'changed'},cid),/ID_REUSE/)
  await assert.rejects(p.command('inbox.submit',original),/BINDING_CHANGED/)
  const second=await p.command('inbox.submit',p.question())
  await until(async()=>(await p.read(second.taskId)).phase==='answered','second result')
  assert.match((await p.read(first.taskId)).result,/连接 A/)
  assert.match((await p.read(second.taskId)).result,/连接 B/)
  assert.deepEqual(p.calls().map(c=>[c.provider,c.hasNote]),[['fixture',true],['fixtureB',false]])
  await p.stop()
  const answer=p.committed().messages.findLast(m=>m.channel==='answer'&&m.taskId===first.taskId)
  assert.equal(answer.sessionId,previous.currentSessionId)
  await p.start()
  const live=await p.rpc('sessions.list',{memberId})
  assert.equal(live.currentSessionId,session.sessionId)
  const third=await change({action:'create',contextMode:'handoff',providerId:'fixtureB',
    references:[{entryId:note.id,revision:note.revision}]},live)
  const last=await p.command('inbox.submit',p.question())
  await until(async()=>(await p.read(last.taskId)).phase==='answered','handoff')
  assert.equal(p.calls()[2].hasNote,true)
  assert.equal(p.calls()[2].sessionId,third.sessionId)
  const originalSession=await change({action:'select',sessionId:previous.currentSessionId},third)
  assert.equal(originalSession.sessionId,previous.currentSessionId)
  assert.equal(p.calls().length,3)
  await p.stop()
})

test('v2 team flow uses all four seats and reopens only unclaimed downstream work',{timeout:18000},async t=>{
  const p=project(t)
  await p.start('committed')
  const {taskId}=await p.command('inbox.submit',p.question('new_task'))
  await p.killAt('committed')
  assert.equal(p.calls().length,1)
  await p.start()
  await until(async()=>{
    const task=await p.read(taskId)
    if(task.steps.some(s=>s.state==='reconciling'))assert.fail(JSON.stringify(task))
    return task.phase==='delivery_ready'
  },'team delivery')
  const stages=p.calls().map(c=>c.kind)
  assert.deepEqual(stages,['brief','plan','work','delivery','review','handoff','summary'])
  assert.equal(new Set(p.calls().map(c=>c.sessionId)).size,4)
  assert.match((await p.read(taskId)).result,/summary/)
  await p.stop()
})

test('unclaimed task pause and step termination survive a restart and waking capacity',{timeout:18000},async t=>{
  const p=project(t)
  p.busy()
  await p.start()
  const task=await p.command('inbox.submit',p.question('new_task'))
  await until(()=>p.waiting(),'resource conflict')
  await p.command('task.pause',{taskId:task.taskId,planRev:1})
  const question=await p.command('inbox.submit',p.question())
  const step=(await p.read(question.taskId)).steps[0]
  await p.command('step.terminate',{stepId:step.stepId,taskId:question.taskId,memberId:step.memberId,expected:step.expected})
  await p.stop()
  await p.start()
  p.capacity()
  const fresh=await p.command('inbox.submit',p.question())
  await until(async()=>(await p.read(fresh.taskId)).phase==='answered','independent question')
  assert.equal((await p.read(task.taskId)).paused,true)
  assert.equal((await p.read(question.taskId)).steps[0].state,'terminated')
  assert.equal(p.calls().length,1)
  await p.stop()
})

test('lost parent stops claiming, persists uncertainty and requires a scoped response to reconcile',{timeout:18000},async t=>{
  const p=project(t)
  await p.start('',30000)
  const {taskId}=await p.command('inbox.submit',p.question())
  await until(()=>p.calls().length,'in-flight request')
  await p.stop(true)
  assert.equal(p.committed().steps[0].state,'reconciling')
  await p.start()
  const step=(await p.read(taskId)).steps[0]
  const outcome=await p.command('attempt.reconcile',{stepId:step.stepId,expected:step.expected})
  assert.equal(outcome.committed,false)
  const {approvals}=await p.rpc('approval.list')
  assert.equal(approvals.length,1)
  assert.equal(approvals[0].challengeId,outcome.challengeId)
  const reply={challengeId:outcome.challengeId,approve:true,evidence:'fixture-cleared-01'}
  await assert.rejects(p.rpc('approval.respond',{...reply,outcome:'not_sent'}),/RECONCILE_REQUIRED/)
  await assert.rejects(p.rpc('approval.respond',{...reply,outcome:'succeeded'}),/RECONCILE_REQUIRED/)
  await p.rpc('approval.respond',{...reply,outcome:'failed'})
  await assert.rejects(p.rpc('approval.respond',{...reply,outcome:'failed'}),/STALE_APPROVAL/)
  assert.equal((await p.read(taskId)).steps[0].state,'failed')
  assert.equal(p.calls().length,1)
  await p.stop()
  assert.equal(p.slots.size,0)
})

test('a decision remains pending after restart without an explicit answer',{timeout:18000},async t=>{
  const p=project(t)
  await p.start('decision')
  const {taskId}=await p.command('inbox.submit',p.question('new_task'))
  await until(async()=>{
    const task=await p.read(taskId)
    if(task.steps.some(s=>s.state==='reconciling'))assert.fail(JSON.stringify(task))
    return task.pendingDecision
  },'decision')
  await p.stop()
  await p.start()
  assert.equal((await p.read(taskId)).pendingDecision,true)
  assert.equal(p.calls().length,1)
  await p.stop()
})

test('worker reaps its isolated unresponsive ACP child on parent disconnect',{timeout:10000},async t=>{
  const p=project(t)
  await p.start('child')
  await p.command('inbox.submit',p.question())
  const pid=await until(p.childPid,'child pid')
  assert.ok(pid>1)
  await p.stop(true)
  assert.throws(()=>process.kill(pid,0),e=>e.code==='ESRCH')
  assert.equal(p.committed().steps[0].state,'reconciling')
})

test('status and command queries never invoke the synthetic adapter or accept sensitive input',async t=>{
  const p=project(t)
  await p.start()
  const initial=await p.rpc('status.read')
  for(let i=0;i<20;i++){
    const current=await p.rpc('status.read')
    assert.equal(current.projectRev,initial.projectRev)
    assert.equal((await p.rpc('command.read',{commandId:'unknown'})).committed,'unknown')
    await p.rpc('sessions.list',{memberId:current.managerId})
  }
  if(process.env.L0_TEST_IDLE==='1'){
    await delay(60000)
    assert.equal((await p.rpc('status.read')).projectRev,initial.projectRev)
    t.diagnostic('60 s idle elapsed with 20 rounds of local queries')
  }
  await assert.rejects(p.command('inbox.submit',{...p.question(),text:'api_key=fixture1234'}),/SENSITIVE_DATA/)
  assert.equal(p.calls().length,0)
  await p.stop()
  assert.equal(JSON.stringify(p.committed()).includes('fixture1234'),false)
})
