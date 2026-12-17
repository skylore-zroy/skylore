'use strict'
// Preloaded only in the fixture worker of this case's isolated temporary tree.
// No production flag or protocol hook is added: it wraps the fixture transport
// response once to exercise an independent review revision and verifies that
// the retained completedResult and feedback reach the matching rework attempt.
const fs=require('node:fs'),path=require('node:path')
const core=path.resolve(__dirname,'../../../..')
const root=process.env.SKYLORE_OS07_ROOT,home=process.env.SKYLORE_OS07_HOME
const windows=process.platform==='win32'
function samePath(a,b){
  if(typeof a!=='string'||typeof b!=='string')return false
  const x=path.resolve(a),y=path.resolve(b)
  return windows?x.toLowerCase()===y.toLowerCase():x===y
}
const workerGuard=path.join(core,'src','l0','worker-guard.js')
if(typeof root==='string'&&typeof home==='string'&&
   samePath(process.argv[1],workerGuard)&&samePath(process.argv[2],root)&&
   samePath(process.cwd(),root)&&samePath(process.env.SKYLORE_HOME,home)&&
   path.basename(path.dirname(root)).startsWith('skylore-os07-'))install()

function install(){
  const adapter=require('../../../../src/v2/adapter')
  if(adapter.createAdapter.__os07)return
  const original=adapter.createAdapter
  const logFile=path.join(home,'probe-calls.jsonl')
  const marker=path.join(home,'probe-revise.marker')
  function log(entry){
    try{
      fs.appendFileSync(logFile,JSON.stringify({pid:process.pid,...entry})+'\n',{mode:0o600})
    }catch{}
  }
  const wrapped=options=>{
    if(!options||typeof options.call!=='function')return original(options)
    return (job,api)=>original({...options,call:async(profile,request)=>{
      const s=job.s||{},t=job.t||{}
      const entry={kind:s.kind||null,key:s.key||null,stage:s.l2Review?.stage||null,
        stepId:s.stepId||null,attemptId:job.a?.attemptId||null,
        hasContinuation:!!s.continuation,revise:false,continuationMatched:null,feedbackMatched:null}
      if(profile.kind==='fixture'&&s.kind==='review'&&s.l2Review?.stage==='item'){
        let first=false
        try{
          fs.writeFileSync(marker,JSON.stringify({taskId:t.taskId,stepId:s.stepId,
            submissionId:s.submissionId}),{mode:0o600,flag:'wx'})
          first=true
        }catch(e){if(e.code!=='EEXIST')throw e}
        if(first){
          entry.revise=true
          log(entry)
          const affected=Array.isArray(s.l2Review.keys)&&s.l2Review.keys.length?
            s.l2Review.keys:['fixture']
          return '只补边界验证\n```skylore\n'+
            JSON.stringify({submissionId:s.submissionId,verdict:'revise',affected})+
            '\n```'
        }
      }
      if(profile.kind==='fixture'&&s.kind==='delivery'&&s.l2Review?.stage==='repair'){
        entry.rework=true
        log(entry)
        return '按退回意见安排补差\n```skylore\n'+
          JSON.stringify({action:'rework',affected:s.l2Review.keys})+
          '\n```'
      }
      if(profile.kind==='fixture'&&s.kind==='work'&&s.continuation){
        let data
        try{data=JSON.parse(request.messages[1].content)}
        catch(e){throw Error('OS07_PROBE_INPUT: '+e.message)}
        const prior=data?.required?.continuation?.completedResult
        const feedback=data?.feedback||''
        entry.continuationMatched=prior==='离线测试连接 · 离线连接 A · work'
        entry.feedbackMatched=/只补边界验证/.test(feedback)
        if(!entry.continuationMatched||!entry.feedbackMatched){
          log(entry)
          throw Error('OS07_PROBE_CONTINUATION: '+
            (entry.continuationMatched?'':'completedResult ')+
            (entry.feedbackMatched?'':'feedback'))
        }
      }
      log(entry)
      return options.call(profile,request)
    }})(job,api)
  }
  wrapped.__os07=true
  adapter.createAdapter=wrapped
}
