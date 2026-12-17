'use strict'
const test=require('node:test')
const {assert,create,job,standard,ctl,fs,path,temp}=require('../../helper.cjs')
const {inputs}=require('../../../src/v2/adapter')
const {pack}=require('../../../src/v2/context')
const {digest}=require('../../../src/v2/common')
const projectResult='保留原表头，已追加 A,1。'
const partial='已写入表头 name,value，数据行尚未写入'
const abort=j=>new Promise(resolve=>j.signal.aborted?resolve():j.signal.addEventListener('abort',resolve,{once:true}))
const target=s=>({...ctl(s),memberId:s.ownerId,taskId:s.taskId})

async function interrupt(h,kind,text){
  const find=snap=>snap.steps.find(s=>(s.key||s.kind)===kind&&s.state==='running')
  const running=await h.until(find)
  const active=find(running)
  await h.send('step.interrupt',{...target(active),text,after:'continue_if_safe'})
  const stopped=await h.until(v=>v.steps.some(s=>s.stepId===active.stepId&&s.state==='reconciling')&&
    !h.host.scheduler.active.has(active.activeAttemptId))
  await h.send('attempt.reconcile',target(stopped.steps.find(s=>s.stepId===active.stepId)))
}

test('L0-05 v3 uses the acknowledged v2 result of A after v1 interruption and keeps B intact',async t=>{
  const jobs=[job('A'),job('B','戊样本')],packets=[]
  const csv=path.join(temp(t),'fixture.csv')
  const h=create(t,async j=>{
    if(j.s.key==='A'){
      packets.push(JSON.parse(inputs(j)[1].content))
      if(j.t.planRev===1){
        fs.writeFileSync(csv,'name,value\n',{flag:'wx'})
        await abort(j)
        return {text:partial}
      }
      if(j.materials.required.continuation.partial===partial)fs.appendFileSync(csv,'A,1\n')
      if(j.t.planRev===2)return {text:projectResult}
      assert.equal(fs.readFileSync(csv,'utf8').split('\n')[0],'name,value')
      return {text:'只复核列名，未重复追加 A,1。'}
    }
    if(j.s.kind==='review'&&j.t.planRev===2){
      await abort(j)
      return {text:'中断旧审核，等待新验收'}
    }
    if(j.s.syncId){
      const a=j.b.steps.find(s=>s.key==='A'),c=j.materials.required.correction
      const correction={correctionId:c.correctionId,level:j.t.planRev===1?'plan':'requirement',
        affectedStepIds:[a.stepId],suggestion:'保留已经写入的内容'}
      if(j.s.kind==='projectSync'&&j.t.planRev===2)
        Object.assign(correction,{goal:'核对导出结果',acceptance:['列名符合验收']})
      if(j.s.kind==='deliverySync')correction.changes=[{stepId:a.stepId,
        assignment:j.t.planRev===1?'追加一行 A,1':'复核导出列名',acceptance:'保留已写入的内容'}]
      return {text:'同步核查',meta:{correction}}
    }
    return standard(j,jobs)
  },{verify:async(s,a)=>({attemptId:a.attemptId,outcome:'cancelled',terminated:true,effects:'cleared',evidence:'隔离测试已确认停止'})})
  await h.submit('开始开发导出')
  await interrupt(h,'A','修订方案，保留表头并追加一行 A,1')
  await h.until(v=>v.steps.some(s=>s.kind==='review'&&s.state==='running'))
  const initial=h.snap().steps.find(s=>s.key==='B')
  await interrupt(h,'review','验收要求改为检查 A 的列名，保留 B')
  const done=await h.idle()
  assert.deepEqual(h.errors,[])
  assert.equal(done.tasks[0].phase,'delivery_ready')
  const {b,p}=h.ctx(),a=b.steps.find(s=>s.key==='A'),other=b.steps.find(s=>s.key==='B')
  const [v1,v2,v3]=b.attempts.filter(x=>x.stepId===a.stepId)
  const trace=b.trace.find(row=>row.kind==='reserved'&&row.attemptId===v3.attemptId)
  const wire=packets[2].required
  t.diagnostic(JSON.stringify({v1:v1.attemptId,v2:v2.attemptId,v3:v3.attemptId,
    previousAttempt:wire.continuation?.previousAttempt,checkpoint:wire.checkpoint?.attemptId,trace:trace.continuationOf,
    completedRefs:wire.checkpoint?.completedRefs,resultRef:v2.resultRef,stale:JSON.stringify(packets[2]).includes(partial),
    callsA:h.calls.filter(k=>k==='A').length,callsB:h.calls.filter(k=>k==='B').length}))
  assert.equal(packets[1].required.continuation.partial,partial)
  assert.equal(v2.status,'succeeded')
  assert.equal(v2.deliveryState,'acknowledged')
  assert.equal(v2.continuationOf,v1.attemptId)
  assert.equal(v3.continuationOf,v2.attemptId)
  assert.equal(trace.continuationOf,v2.attemptId)
  assert.ok(!v3.retryOf)
  assert.equal(wire.continuation.previousAttempt,v2.attemptId)
  assert.equal(wire.continuation.completedResult,projectResult)
  assert.equal(wire.continuation.sha256,digest(projectResult))
  assert.equal(wire.checkpoint.attemptId,v2.attemptId)
  assert.ok(wire.checkpoint.completedRefs.includes(v2.resultRef))
  assert.match(wire.assignment,/复核导出列名/)
  assert.match(wire.checkpoint.remaining,/仅补差/)
  assert.ok(!JSON.stringify(packets[2]).includes(partial))
  assert.equal(fs.readFileSync(csv,'utf8'),'name,value\nA,1\n')
  assert.equal(other.evidenceId,initial.evidenceId)
  assert.equal(other.activeAttemptId,initial.activeAttemptId)
  assert.equal(h.calls.filter(k=>k==='A').length,3)
  assert.equal(h.calls.filter(k=>k==='B').length,1)
  assert.equal(b.evidence.find(e=>e.evidenceId===v1.partialEvidenceId).body,partial)
  assert.equal(b.evidence.find(e=>e.evidenceId===v2.resultRef).body,projectResult)
  // Corrupt only this detached snapshot. Missing receipts and changed
  // completed results must never fall back to an older interruption.
  const read=()=>pack(p,b,b.tasks[0],a)
  assert.equal(read().materials.required.continuation.completedResult,projectResult)
  v2.deliveryState='unknown'
  assert.throws(read,{code:'EVIDENCE_CHANGED'})
  v2.deliveryState='acknowledged'
  b.evidence.find(e=>e.evidenceId===v2.resultRef).body=partial
  assert.throws(read,{code:'EVIDENCE_CHANGED'})
})
