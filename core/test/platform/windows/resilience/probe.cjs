'use strict'
// Preloaded only in the fixture CLI process tree of this case's isolated
// home, project and temporary directory. It interposes in the fixture worker
// alone, never on a live provider or the shared runtime. No production flag
// or protocol hook is added.
const path=require('node:path'),fs=require('node:fs')
const core=path.resolve(__dirname,'../../../..')
const root=process.env.OS06_ROOT,home=process.env.SKYLORE_HOME
const windows=process.platform==='win32'
function samePath(a,b){
  if(typeof a!=='string'||typeof b!=='string')return false
  const x=path.resolve(a),y=path.resolve(b)
  return windows?x.toLowerCase()===y.toLowerCase():x===y
}
if(typeof root==='string'&&samePath(process.argv[1],path.join(core,'src/l0/worker-guard.js'))&&
   samePath(root,process.argv[2])&&samePath(root,process.cwd())&&
   samePath(home,path.join(path.dirname(root),'独立 后台'))&&
   path.basename(path.dirname(root)).startsWith('skylore-os06w-'))install()

function install(){
  const phase=process.env.OS06_BARRIER
  const {Store}=require('../../../../src/store')
  const adapter=require('../../../../src/v2/adapter')
  const marker=path.join(home,'barrier.json')
  function stop(name,details){
    if(phase!==name||fs.existsSync(marker))return
    fs.writeFileSync(marker+'.new',JSON.stringify({name,pid:process.pid,...details}),{mode:0o600})
    fs.renameSync(marker+'.new',marker)
    // Park after the transaction lock is released. Bound faulty test runs.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,15000)
  }
  const change=Store.prototype.change
  Store.prototype.change=function(...args){
    const result=change.apply(this,args)
    if(!['accepted','claimed','work-committed'].includes(phase)||fs.existsSync(marker))return result
    const db=this.load()
    if(db.l0?.fixture!==true)throw Error('fixture worker required')
    const b=db.boards[0],cmd=b?.commands.find(c=>c.id==='fault-case')
    if(!cmd)return result
    const taskId=cmd.result.taskId
    stop('accepted',{taskId})
    const a=b.attempts.findLast(r=>r.taskId===taskId)
    if(a?.status==='starting'&&!a.preparingAt&&!a.dispatchAt)
      stop('claimed',{taskId,attemptId:a.attemptId,deliveryId:a.deliveryId})
    const s=b.steps.find(s=>s.taskId===taskId&&s.kind==='work'&&s.state==='succeeded')
    if(s)stop('work-committed',{taskId,attemptId:s.activeAttemptId,stepId:s.stepId,
      evidenceId:s.evidenceId,resultHash:s.resultHash})
    return result
  }
  const create=adapter.createAdapter
  adapter.createAdapter=options=>{
    if(!options.call)throw Error('fixture transport required')
    return (job,api)=>create({...options,call:(profile,request)=>{
      if(profile.kind!=='fixture')throw Error('fixture profile required')
      const entry={taskId:job.t.taskId,stepId:job.s.stepId,attemptId:job.a.attemptId,kind:job.s.kind}
      fs.appendFileSync(path.join(home,'calls.jsonl'),JSON.stringify(entry)+'\n',{mode:0o600,flush:true})
      stop('received',entry)
      if(phase==='child-exit'&&job.s.kind==='answer'){
        // Let the actual client transport write initialize, then exit without
        // a response. No installed ACP program or shell is involved.
        return require('../../../../src/connect').call({kind:'acp',exe:process.execPath,
          args:['-e',`
            process.stdin.once('data',()=>{
              require('node:fs').writeFileSync(require('node:path').join(process.env.SKYLORE_HOME,'child.pid'),
                String(process.pid),{mode:0o600,flag:'wx'})
              process.exit(42)
            })
            setTimeout(()=>process.exit(43),6000)
          `]},request)
      }
      if(phase==='child'&&!fs.existsSync(path.join(home,'child.pid'))){
        return require('../../../../src/connect').call({kind:'acp',exe:process.execPath,
          args:[path.join(__dirname,'stubborn-child.cjs')]},request)
      }
      return options.call(profile,request)
    }})(job,api)
  }
}
