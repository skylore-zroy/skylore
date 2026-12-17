'use strict'
// Loaded solely by this suite into a new isolated worker. The probe freezes
// the worker after fsync and before returning to the caller. Production has
// no crash command, fixture keyword, sleep barrier or writable plugin path.
const fs=require('node:fs'),path=require('node:path')
const {Store}=require('../../../src/store')
const {digest}=require('../../../src/v2/common')
const adapter=require('../../../src/v2/adapter')
const root=process.env.SKYLORE_HOME
const phase=process.env.TEST_BARRIER
let stopped=false
function barrier(name,attemptId){
  if(stopped||phase!==name)return
  stopped=true
  fs.writeFileSync(path.join(root,'barrier.tmp'),JSON.stringify({name,attemptId,pid:process.pid}),{mode:0o600})
  fs.renameSync(path.join(root,'barrier.tmp'),path.join(root,'barrier'))
  process.kill(process.pid,'SIGSTOP')
}
const change=Store.prototype.change
Store.prototype.change=function(...args){
  const ret=change.apply(this,args)
  if(!phase||stopped)return ret
  const db=this.load()
  if(db.l0?.fixture!==true)throw Error('offline worker required')
  const a=db.boards[0].attempts.at(-1)
  if(a?.status==='starting'&&!a.preparingAt)barrier('claimed',a.attemptId)
  if(a?.preparingAt&&!a.dispatchAt)barrier('preparing',a.attemptId)
  if(a?.dispatchAt&&!a.startEvidence)barrier('dispatch',a.attemptId)
  if(a?.status==='succeeded')barrier('committed',a.attemptId)
  return ret
}
const create=adapter.createAdapter
adapter.createAdapter=options=>{
  const call=options.call
  if(!call)throw Error('uncontrolled transport')
  return async(job,api)=>create({...options,call:async(profile,request)=>{
    if(profile.kind!=='fixture')throw Error('uncontrolled provider')
    const {messages}=request
    const record={attemptId:job.a.attemptId,taskId:job.t.taskId,sessionId:job.a.sessionId,
      stepId:job.s.stepId,kind:job.s.kind,deliveryId:job.a.deliveryId,provider:profile.id,
      inputDigest:digest(messages),hasNote:JSON.stringify(messages).includes('fixture-note')}
    fs.appendFileSync(path.join(root,'calls.jsonl'),JSON.stringify(record)+'\n',{mode:0o600,flush:true})
    barrier('received',record.attemptId)
    if(phase==='child'){
      return require('../../../src/connect').call({kind:'acp',exe:process.execPath,
        args:[path.join(__dirname,'stubborn.cjs')]},request)
    }
    if(phase==='decision'&&job.s.kind==='brief')return '等待用户核实\n\x60\x60\x60skylore\n{"needsUser":"测试确认"}\n\x60\x60\x60'
    return call(profile,request)
  }})(job,api)
}
