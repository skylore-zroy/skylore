'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {Store}=require('../../src/store')
const {board}=require('../../src/v2/common')
const {Mailbox,connect,createMonitor}=require('../../src/l1')
const {randomUUID}=require('node:crypto')

// Every test has a real, private Store and journal. No Host or model is started.
function setup(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'skylore-l1-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const seed=structuredClone(require('../fixtures/start-v1.json'))
  const p=seed.projects[0],pid=p.id,other=randomUUID()
  seed.projects.push({...structuredClone(p),id:other})
  fs.writeFileSync(path.join(dir,'team-v1.json'),JSON.stringify(seed))
  const store=new Store(dir)
  const [project,delivery,review,front,back]=p.members.map(m=>m.id)
  store.change(db=>{
    for(const key of [pid,other]){
      const {b}=board(db,key)
      for (const taskId of ['T04','T07']) b.tasks.push({taskId,title:taskId,phase:'executing',
        planRev:taskId==='T04'?3:1,contractRev:1,decisions:[],submissions:[],acceptance:[]})
    }
  })
  let time=100,seq=0
  const now=()=>time, advance=ms=>{time+=ms}
  const open=(key=pid)=>new Mailbox(new Store(dir),key,{now,retryDelays:[5,15,45]})
  const box=open()
  const appointments=new Map()
  const timer={setTimer(fn,delay){const token=++seq;appointments.set(token,{fn,due:time+delay});return token},
    clearTimer(key){appointments.delete(key)}}
  const port={availability:()=>({available:true}),send:()=>({kind:'completed'})}
  const attach=(mailbox,overrides={})=>{
    const link=connect(mailbox,{...port,...overrides},timer)
    t.after(()=>link.close())
    return link
  }
  const mail=(key,recipients=[front])=>({taskId:'T04',messageId:key,kind:'notice',text:'仅本次正文 '+key,
      senderId:project,recipientIds:recipients})
  const change=fn=>store.change(db=>fn(board(db,pid)))
  return {store,box,pid,other,open,project,delivery,review,front,back,advance,now,attach,mail,change,appointments}
}
const unsent={kind:'not_sent',transient:true,unsent:true,terminated:true,effects:'none'}
test('真实 Store 的定向投递、全员副本、并发领取与重启去重',async t=>{
  const {box,front,back,review,mail,attach,open,other,store}=setup(t)
  const packets=[],link=attach(box,{send(p,emit){
    packets.push(p);emit({kind:'sent'});emit({kind:'accepted',turnId:randomUUID()})
    return {kind:'completed'}
  }})
  const m=mail('m1',[front,back,front])
  const result=link.send(m),rev=store.load().revision
  assert.equal(result.deliveryIds.length,2)
  assert.equal(open().post({...m,recipientIds:[back,front]}).duplicate,true)
  assert.equal(store.load().revision,rev)
  assert.throws(()=>box.post({...m,text:'替换正文'}),{code:'MESSAGE_ID_REUSE'})
  assert.throws(()=>box.post({...m,kind:'heartbeat'}),{code:'NOT_BUSINESS_MAIL'})
  assert.deepEqual(box.inbox(review),[])
  assert.ok(!JSON.stringify(box.inbox(front)).includes('正文'))
  assert.deepEqual(open(other).inbox(front),[])
  await Promise.all([link.flush(),attach(open()).flush()])
  assert.deepEqual(packets.map(x=>x.recipientId).sort(),[front,back].sort())
  assert.ok(packets.every(x=>x.text===m.text&&!x.recipientIds))
  assert.ok(open().history('T04').deliveries.every(d=>d.status==='completed'))
  assert.deepEqual(open().pending().recipients,[])
  link.send(mail('m2',[front]))
  await link.flush()
  assert.equal(packets.length,3)
  assert.equal(packets.at(-1).text,'仅本次正文 m2')
})
test('普通消息排队，跨任务不能误插，用户纠正只进入对应在途回合',async t=>{
  const {box,front,mail,attach}=setup(t)
  const out=[],seat={busy:true,sessionId:null,taskId:'T07',turnId:'t7',canSteer:true}
  const link=attach(box,{availability:()=>seat,send:p=>{out.push(p);return {kind:'completed'}},
    steer:p=>{out.push(p);return {kind:'completed'}}})
  link.send(mail('ordinary'))
  seat.sessionId=box.history('T04').deliveries[0].sessionId
  assert.throws(()=>link.send({...mail('bad'),kind:'correction'}),{code:'CORRECTION_REQUIRES_USER'})
  link.send({...mail('urgent'),kind:'correction',senderId:'user'})
  assert.equal((await link.flush())[0].wait,'correction_queued')
  Object.assign(seat,{taskId:'T04',turnId:'t4',canSteer:false})
  assert.equal((await link.flush())[0].wait,'correction_queued')
  seat.canSteer=true
  await link.flush()
  assert.deepEqual(out.map(p=>[p.messageId,p.mode,p.turnId]),[['urgent','steer','t4']])
  assert.equal(box.inbox(front)[0].status,'queued')
  seat.busy=false
  await link.flush()
  assert.equal(out.at(-1).messageId,'ordinary')
})
test('占用与暂停不消耗次数，跨重启重试受原上限约束，耗尽只通知一次',async t=>{
  const {box,attach,mail,advance,now,change,open}=setup(t)
  const sent=[],seat={externalWriter:true}
  const port={availability:()=>seat,send:p=>{sent.push(p);return unsent}}
  const one=attach(box,port)
  one.send(mail('busy'))
  assert.equal((await one.flush())[0].wait,'unavailable')
  assert.equal(box.history('T04').deliveries[0].attempts.length,0)
  seat.externalWriter=false
  await one.flush()
  one.close()
  const two=attach(open(),port)
  advance(4)
  await two.flush()
  assert.equal(sent.length,1)
  advance(1)
  change(({b})=>b.tasks[0].paused=true)
  await two.flush()
  assert.equal(sent.length,1)
  change(({b})=>b.tasks[0].paused=false)
  await two.flush()
  advance(15)
  await two.flush()
  advance(45)
  await two.flush()
  advance(5000)
  await two.flush()
  assert.equal(sent.length,4)
  assert.equal(new Set(sent.map(p=>p.deliveryId)).size,1)
  assert.equal(new Set(sent.map(p=>p.attemptId)).size,4)
  const monitor=createMonitor()
  assert.equal(monitor.scan(box.observations(),now())[0].reason,'delivery_failed')
  assert.deepEqual(monitor.scan(box.observations(),now()),[])
})
test('接单回执迟到、绑定变化、断线以及进程崩溃都不会引起自动重做',async t=>{
  const {box,front,back,review,project,attach,mail,open,advance,change}=setup(t)
  const calls=[],link=attach(box,{send:p=>{
    calls.push(p)
    if(p.recipientId===back) throw Error('dropped')
    return unsent
  }})
  link.send(mail('race',[front,back,review]))
  await link.flush()
  const ok=calls.find(x=>x.recipientId===front)
  link.receive(ok.deliveryId,{attemptId:ok.attemptId,kind:'accepted',turnId:'restored'})
  change(({p})=>p.members.find(m=>m.id===review).codexModel='changed')
  advance(100)
  assert.equal((await link.flush())[0].wait,'binding_changed')
  assert.equal(calls.length,3)
  assert.equal(box.inbox(front)[0].status,'delivered')
  assert.equal(box.inbox(back)[0].status,'unknown')
  box.post(mail('crash',[project]))
  const pending=box.claimNext(project,{available:true})
  assert.ok(pending.attemptId)
  const resumed=open()
  assert.equal(resumed.inbox(project)[0].status,'sending')
  assert.ok(!resumed.pending().recipients.includes(project))
  resumed.post(mail('next',[project]))
  assert.equal(resumed.claimNext(project,{available:true}).wait,'busy')
})
test('T04 在原任务跨岗位整改，更新与信件原子落盘，保留最新成果并定向复验',async t=>{
  const {box,open,front,back,project,delivery,pid,attach,store}=setup(t)
  const sent=[],link=attach(box,{send:p=>{sent.push(p);return {kind:'completed'}}})
  const original=structuredClone(store.load().boards[0].tasks)
  const issue={projectId:pid,taskId:'T04',issueId:'wrong-checkpoint',stepId:'integration',reporterId:front,
    projectLeadId:project,deliveryId:delivery,reason:'已完成的写入被标成待办',records:[
      {stepId:'A',planRev:1,ordinal:1,evidenceId:'old',kind:'checkpoint',summary:'数据行尚未写入'},
      {stepId:'A',planRev:2,ordinal:2,evidenceId:'good',kind:'result',summary:'已完成写入'},
      {stepId:'B',planRev:2,ordinal:1,evidenceId:'other',kind:'result',summary:'独立成果 B'}]}
  box.openRepair(issue)
  const assignment={kind:'assign',actorId:delivery,eventId:'dispatch',expectedRev:0,workerId:back,
    affectedStepIds:['A'],remaining:'仅核对列名',verify:'确认没有重复写入'}
  assert.throws(()=>link.respond(issue.issueId,{...assignment,workerId:'missing'}))
  assert.equal(open().history('T04').repairs[0].rev,0)
  assert.equal(link.respond(issue.issueId,assignment).state.status,'assigned')
  assert.equal(open().repair(issue.issueId,assignment).mail,null)
  await link.flush()
  assert.match(sent[0].text,/已完成写入/)
  assert.doesNotMatch(sent[0].text,/尚未写入|独立成果 B/)
  link.respond(issue.issueId,{eventId:'patched',actorId:back,expectedRev:1,kind:'fixed',evidenceId:'patch',summary:'只复核列名'})
  await link.flush()
  link.respond(issue.issueId,{eventId:'checked',actorId:front,expectedRev:2,kind:'verified',passed:true,summary:'通过'})
  await link.flush()
  assert.deepEqual(sent.map(p=>p.recipientId),[back,front,delivery])
  assert.ok(sent.every(p=>p.taskId==='T04'))
  assert.deepEqual(store.load().boards[0].tasks,original)
  const state=open().history('T04').repairs[0]
  assert.equal(state.status,'resolved')
  assert.ok(state.records.some(x=>x.evidenceId==='other'))
  assert.deepEqual(box.notices('T04').map(n=>n.operation),['assign','fixed','verified'])
})
test('特殊操作提示在独立通道内合并，纯读取，不会变成业务消息',async t=>{
  const {box,front,pid,attach,mail,store,now,advance}=setup(t)
  const link=attach(box,{send:()=>unsent})
  link.send({...mail('correction'),kind:'correction',senderId:'user'})
  await link.flush()
  advance(5)
  await link.flush()
  const signal={projectId:pid,taskId:'T04',reason:'writer_busy',at:now(),recipientId:front,
    eventId:'evt-1',detail:'private metadata'}
  const rev=store.load().revision
  const rows=box.notices('T04',[signal,signal,{...signal,projectId:'other',eventId:'foreign'}])
  assert.deepEqual(rows.map(n=>n.operation),['correction','retry','writer_busy'])
  assert.deepEqual(rows,box.notices('T04',[signal]))
  assert.ok(!JSON.stringify(rows).includes('private metadata'))
  assert.throws(()=>link.send(rows[0]),{code:'NOT_BUSINESS_MAIL'})
  assert.equal(box.inbox(front).length,1)
  assert.equal(store.load().revision,rev)
})
test('不同任务的纠正互不阻塞，重试不能改投其他回合或另发新消息',async t=>{
  const {box,mail,attach,advance}=setup(t)
  const seat={busy:true,taskId:'T04',turnId:'first',canSteer:true}
  const calls=[]
  const link=attach(box,{availability:()=>seat,send:p=>{calls.push(p);return {kind:'completed'}},
    steer:p=>{calls.push(p);return unsent}})
  const correction={senderId:'user',kind:'correction'}
  const other=link.send({...mail('other'),...correction,taskId:'T07'})
  link.send({...mail('current'),...correction})
  seat.sessionId=box.history('T04').deliveries[0].sessionId
  await link.flush()
  assert.deepEqual(calls.map(p=>p.messageId),['current'])
  assert.equal(box.cancel(other.deliveryIds[0]),true)
  advance(5)
  seat.turnId='second'
  assert.equal((await link.flush())[0].wait,'turn_changed')
  seat.busy=false
  assert.equal((await link.flush())[0].wait,'turn_changed')
  assert.equal(calls.length,1)
  const old=box.history('T04').deliveries[0]
  assert.equal(old.targetTurnId,'first')
  assert.throws(()=>link.receive(old.deliveryId,{kind:'accepted',turnId:'second',
    attemptId:old.attempts[0].attemptId}),{code:'TURN_MISMATCH'})
})
test('撤销、项目串线和版本变化不会唤醒成员或产生旧补差',async t=>{
  const {pid,other,front,back,delivery,box,mail,attach,change,advance}=setup(t)
  const calls=[],link=attach(box,{send:p=>{calls.push(p);return unsent}})
  assert.throws(()=>box.post({...mail('different'),projectId:other}),{code:'PROJECT_MISMATCH'})
  const first=link.send(mail('withdraw'))
  await link.flush()
  const repair={projectId:pid,taskId:'T04',issueId:'fix',stepId:'integration',reporterId:front,reason:'需要修正'}
  box.openRepair(repair)
  box.cancel(first.deliveryIds[0])
  advance(5)
  await link.flush()
  link.send(mail('stale'))
  change(({b})=>b.tasks[0].planRev++)
  assert.equal((await link.flush())[0].wait,'plan_changed')
  assert.throws(()=>link.respond('fix',{eventId:'dispatch',kind:'assign',expectedRev:0,actorId:delivery,
    remaining:'旧要求',verify:'确认',workerId:back}),{code:'STALE_REPAIR'})
  assert.throws(()=>box.openRepair({...repair,planRev:3}),{code:'STALE_REPAIR'})
  assert.equal(calls.length,1)
})
test('定时投递和确认撤销重试均不依赖轮询，关闭后迟到结果仍回原任务',async t=>{
  const {attach,box,mail,appointments,now,advance}=setup(t)
  const calls=[]
  const link=attach(box,{send(p,emit){calls.push(p);return emit(unsent)}})
  async function tick(ms){
    advance(ms)
    const [key,event]=[...appointments.entries()].find(([,v])=>v.due<=now())
    appointments.delete(key)
    event.fn()
    await new Promise(resolve=>setImmediate(resolve))
  }
  link.send(mail('auto'))
  await tick(0)
  await tick(5)
  assert.equal(calls.length,2)
  const {deliveryId,attemptId}=calls[1]
  link.receive(deliveryId,{kind:'accepted',attemptId,turnId:'confirmed'})
  await tick(15)
  assert.equal(calls.length,2)
  link.close()
  link.receive(deliveryId,{kind:'completed',attemptId})
  assert.equal(box.history('T04').deliveries[0].status,'completed')
  assert.equal(appointments.size,0)
})
