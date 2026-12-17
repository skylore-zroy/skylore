'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {Store}=require('../../src/store')
const {board,event}=require('../../src/v2/common')
const {Mailbox}=require('../../src/l1')
const mail=require('../../src/l2/mail')

// Real journal and Store, private fixture, explicit clock. No transport, host
// or model is registered, even when verifying the L1 native queue boundary.
function setup(test) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'skylore-l2-mail-'))
  test.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const p=structuredClone(require('../fixtures/start-v1.json').projects[0])
  const [lead,delivery,review,front,back]=p.members.map(m=>m.id)
  const store=new Store(dir)
  store.change(db=>{
    for (const pid of ['p','other']) {
      db.projects.push({...structuredClone(p),id:pid})
      const {b}=board(db,pid)
      for (const taskId of ['T04','T07']) {
        b.tasks.push({taskId,title:taskId,planRev:1,contractRev:1,phase:'executing',
          acceptance:[],decisions:[],submissions:[]})
        b.steps.push({taskId,stepId:taskId+'-work',kind:'work',ownerId:front,state:'queued',stepRev:1})
      }
    }
  })
  const input={id:'m',from:front,to:back,kind:'consult',text:'请确认导出列名。',stepId:'T04-work'}
  const action=(fn,{pid='p',tid='T04',now=100}={})=>db=>{
    const ctx={...board(db,pid,false),now}
    return fn(ctx,ctx.b.tasks.find(t=>t.taskId===tid))
  }
  const write=(fn,opt)=>store.change(action(fn,opt))
  const read=(fn,opt)=>action(fn,opt)(new Store(dir).load())
  return {write,read,store,input,lead,delivery,review,front,back}
}

test('直接咨询随事务持久化，重放和已读不再派发，不向原生队列或任务正文重复写信',t=>{
  const {store,write,read,input,front,back,review}=setup(t)
  const before=read(({b})=>b)
  const send=(ctx,task)=>mail.record(ctx,task,input)
  const first=write(send)
  assert.equal(first.duplicate,false)
  assert.equal(first.createdAt,100)
  assert.equal(first.readAt,null)
  assert.ok(first.deliveryId)
  const rev=store.load().revision
  assert.deepEqual(write(send,{now:101}),{...first,duplicate:true})
  assert.equal(store.load().revision,rev)
  const receive=(ctx,task)=>mail.inbox(ctx,task,back)
  const [item]=read(receive)
  assert.equal(item.text,input.text)
  assert.equal(item.kind,'consult')
  assert.deepEqual(read(mail.history),[item])
  for (const mid of [front,review]) assert.deepEqual(read((ctx,task)=>mail.inbox(ctx,task,mid)),[])
  assert.deepEqual(read(receive,{tid:'T07'}),[])
  assert.deepEqual(read(receive,{pid:'other'}),[])
  const acknowledge=(ctx,task)=>mail.ack(ctx,task,back,['m','m'])
  assert.equal(write(acknowledge,{now:120}),1)
  assert.equal(write(acknowledge,{now:130}),0)
  assert.equal(write(send,{now:140}).readAt,120)
  assert.deepEqual(read(receive),[])
  assert.deepEqual(read(mail.history),[{...item,readAt:120}])
  assert.equal(store.load().revision,rev+1)
  const after=read(({b})=>b)
  for (const key of ['tasks','steps','attempts','messages','inbox']) assert.deepEqual(after[key],before[key])
  assert.deepEqual(new Mailbox(store,'p').pending().recipients,[])
  assert.equal(after.l2Mail.deliveries[0].attempts.length,1)
  assert.equal(JSON.stringify(after).split(input.text).length,2)
})

test('拒绝换正文、同类换话题、换步骤、跨任务和非名录成员，失败的批量确认整批回滚',t=>{
  const {store,write,read,input,back,review}=setup(t)
  const send=(changes,opt)=>write((ctx,task)=>mail.record(ctx,task,{...input,...changes}),opt)
  send({})
  send({id:'review',to:review})
  const rev=store.load().revision
  for (const changes of [{text:'替换'},{kind:'request'},{stepId:null},{to:review}])
    assert.throws(()=>send(changes),{code:'MESSAGE_ID_REUSE'})
  assert.throws(()=>send({stepId:null},{tid:'T07'}),{code:'MESSAGE_ID_REUSE'})
  assert.throws(()=>send({id:'other',stepId:'T07-work'}),{code:'INVALID_TARGET'})
  for (const changes of [{from:'missing'},{to:'missing'}])
    assert.throws(()=>send({...changes,id:'other'}),{code:'NOT_FOUND'})
  for (const kind of ['system_notice','receipt','heartbeat'])
    assert.throws(()=>send({id:'other',kind}),{code:'NOT_BUSINESS_MAIL'})
  assert.throws(()=>send({id:'other',text:'a'.repeat(16001)}),{code:'INVALID_INPUT'})
  assert.throws(()=>read((ctx,task)=>mail.inbox(ctx,{...task},back)),{code:'NOT_AUTHORIZED'})
  assert.throws(()=>write((ctx,task)=>mail.ack(ctx,task,back,['m','review'])),{code:'NOT_FOUND'})
  assert.throws(()=>write((ctx,task)=>mail.ack(ctx,task,back,['m']),{tid:'T07'}),{code:'NOT_FOUND'})
  assert.throws(()=>write((ctx,task)=>{
    mail.ack(ctx,task,back,['m'])
    mail.record(ctx,task,{...input,id:'rolled-back'})
    throw Error('abort')
  }),/abort/)
  assert.equal(store.load().revision,rev)
  assert.deepEqual(read((ctx,task)=>mail.inbox(ctx,task,back)).map(m=>m.id),['m'])
  assert.equal(send({},{pid:'other'}).duplicate,false)
})

test('未读按入箱顺序限条数和正文长度，未确认的剩余部分可在下一次读取',t=>{
  const {write,read,input,back}=setup(t)
  write((ctx,task)=>{
    for (let i=0;i<36;i++) mail.record(ctx,task,{...input,id:String(i),text:i<2?'字'.repeat(16000):'小'})
  })
  const unread=(ctx,task)=>mail.inbox(ctx,task,back).map(x=>x.id)
  const consume=ids=>write((ctx,task)=>mail.ack(ctx,task,back,ids))
  assert.deepEqual(read(unread),['0','1'])
  assert.deepEqual(read((ctx,task)=>mail.inbox(ctx,task,back,'35')).map(m=>m.id),['35'])
  assert.equal(consume(['1']),1)
  const batch=read(unread)
  assert.equal(batch.length,32)
  assert.equal(batch[0],'0')
  assert.throws(()=>consume(batch.concat('33')),{code:'INVALID_INPUT'})
  assert.equal(consume(batch),32)
  assert.deepEqual(read(unread),['33','34','35'])
  assert.equal(read(mail.history).length,36)
})

test('特殊提示独立持久化，同一事件合并，旧事件滚动后仍保留证据引用',t=>{
  const {store,write,read,input,back}=setup(t)
  const info={id:'replace',operation:'transferred',stepId:input.stepId,text:'已保留现有代码，\n由同事接手验证。'}
  const save=(ctx,task)=>mail.note(ctx,task,info)
  const n=write(save)
  assert.equal(n.kind,'system_notice')
  assert.equal(n.text,'已保留现有代码， 由同事接手验证。')
  assert.ok(n.noticeId)
  const rev=store.load().revision
  assert.deepEqual(write(save,{now:120}),n)
  assert.equal(store.load().revision,rev)
  assert.throws(()=>write((ctx,task)=>mail.note(ctx,task,{...info,text:'改变事件'})),{code:'NOTICE_ID_REUSE'})
  assert.deepEqual(read(mail.notes,{tid:'T07'}),[])
  write(({b})=>{
    for(let i=0;i<520;i++) event(b,'noise')
    b.issues=[{issueId:'q',taskId:'T04',stepId:input.stepId,state:'escalated',createdAt:130,
      reason:'不要复制正文',impactId:'proof',receipt:{at:140,evidenceId:'decision'}}]
  })
  const items=read(mail.notes)
  assert.deepEqual(items.map(x=>x.operation),['transferred','issue_opened','escalate'])
  assert.equal(items[0].noticeId,n.noticeId)
  assert.equal(items[1].evidenceId,'proof')
  assert.equal(items[2].evidenceId,'decision')
  assert.ok(!JSON.stringify(items).includes('不要复制正文'))
  assert.deepEqual(read((ctx,task)=>mail.inbox(ctx,task,back)),[])
  assert.deepEqual(read(mail.history),[])
})

test('L1 只读监测投影 v2 步骤，静默、控制等待和送达待核区分，重复快照稳定',t=>{
  const {read,write,store,input}=setup(t)
  write(({b})=>{
    for (const s of b.steps) {
      const attemptId=s.taskId+'-a'
      Object.assign(s,{activeAttemptId:attemptId,state:'running',assignmentId:'assign-'+s.stepId})
      b.attempts.push({taskId:s.taskId,stepId:s.stepId,attemptId,claimedAt:0,dispatchAt:1,lastProgressAt:10})
      b.messages.push({messageId:s.assignmentId,taskId:s.taskId,text:'内部资料',sealed:false,
        deliveries:[{recipientId:s.ownerId,deliveryId:'delivery-'+s.stepId}]})
    }
  })
  const rev=store.load().revision
  assert.deepEqual(read(mail.monitor,{now:300009}),[])
  const inspect=(ctx,task)=>{
    Object.defineProperty(ctx.b.messages[0],'text',{get(){throw Error('监测不应读取正文')}})
    Object.freeze(ctx.b.steps[0])
    Object.freeze(task)
    Object.freeze(ctx.b)
    return mail.notes(ctx,task)
  }
  const rows=read(inspect,{now:300010})
  assert.deepEqual(rows.map(n=>n.operation),['quiet'])
  assert.equal(rows[0].stepId,input.stepId)
  assert.equal(rows[0].deliveryId,'delivery-'+input.stepId)
  assert.deepEqual(read(inspect,{now:420000}),rows)
  assert.equal(store.load().revision,rev)
  write((ctx,task)=>{task.paused=true})
  assert.deepEqual(read(mail.monitor,{now:500000}),[])
  write(({b},task)=>{task.paused=false;b.steps[0].state='reconciling'})
  assert.deepEqual(read(mail.monitor).map(a=>a.reason),['delivery_unknown'])
  write(({b})=>{b.attempts[0].exited=true})
  assert.deepEqual(read(mail.notes).map(n=>n.operation),['process_exited'])
})

test('现有 L1 连接异常仅显示一次，v2 会话占用、重投、换人提供证据，不产生新信',t=>{
  const {read,write,store,input,back}=setup(t)
  const box=new Mailbox(store,'p',{now:()=>50})
  box.post({taskId:'T04',messageId:'native',kind:'notice',senderId:'user',recipientIds:[back],text:'原生会话内容'})
  const {attemptId,deliveryId}=box.claimNext(back,{available:true})
  box.receipt(deliveryId,{attemptId,kind:'unknown'})
  write(({b})=>{
    const target={taskId:'T04',stepId:input.stepId,memberId:back,at:60}
    event(b,'mailbox.waiting',{...target,mailId:'wait'})
    event(b,'mailbox.waiting',{...target,mailId:'wait'})
    event(b,'mailbox.sent',{...target,mailId:'wait',attemptId:'v2'})
    event(b,'mailbox.forked',{...target,attemptId:'v2'})
    event(b,'step.assigned',target)
    event(b,'step.assigned',{...target,repair:true})
    event(b,'step.assigned',{...target,transferId:'consent'})
    event(b,'step.assigned',{...target,taskId:'T07'})
  })
  const rev=store.load().revision
  const notes=read(mail.notes)
  assert.deepEqual(notes.map(n=>n.operation),['delivery_unknown','writer_busy','retry','session_changed','transferred'])
  assert.equal(notes[0].attemptId,attemptId)
  assert.equal(notes[0].deliveryId,deliveryId)
  assert.ok(!JSON.stringify(notes).includes('原生会话内容'))
  assert.deepEqual(read(mail.notes,{now:500000}),notes)
  assert.deepEqual(read(mail.history),[])
  assert.equal(store.load().revision,rev)
  assert.equal(box.history('T04').deliveries[0].attempts.length,1)
})

test('暂停时保留未读，逐封回执不改变暂停状态，不重复生成步骤或原生投递',t=>{
  const {store,write,read,input,back}=setup(t)
  write((ctx,task)=>{
    task.paused=true
    mail.record(ctx,task,{...input,kind:'staff'})
  })
  const item=read((ctx,task)=>mail.inbox(ctx,task,back,input.id))[0]
  assert.equal(item.kind,'staff')
  const steps=read(({b})=>b.steps)
  assert.equal(write((ctx,task)=>mail.ack(ctx,task,back,[item.id])),1)
  assert.equal(read((ctx,task)=>task.paused),true)
  assert.deepEqual(read(({b})=>b.steps),steps)
  assert.deepEqual(read((ctx,task)=>mail.inbox(ctx,task,back)),[])
  assert.deepEqual(new Mailbox(store,'p').pending().recipients,[])
})
