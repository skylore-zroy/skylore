'use strict'

const {setTimeout:delay}=require('node:timers/promises')
const {need,position}=require('../v2/common')
const {createAdapter}=require('../v2/adapter')
const {builtins}=require('../connect')
const state=require('./state')

function profiles(fixture){
  return fixture?[
    {id:'fixture',name:'离线连接 A',kind:'fixture',model:'modelA'},
    {id:'fixtureB',name:'离线连接 B',kind:'fixture',model:'modelB'}
  ]:builtins().filter(p=>p.kind!=='echo')
}

// Discovery never starts a client. A login cannot be inferred from an
// executable, a cached model catalog, a simulated reply or a different route.
async function connectionDetails(list,{task,sessions,catalog=require('../codex').catalog}={}){
  const observed=new Set(),bindings=new Map()
  for(const run of task?.attempts||[]){
    if(run.status!=='succeeded'||run.deliveryState!=='acknowledged'||!run.dispatchAt||!run.finishedAt||
       !run.memberId||!run.sessionId||!Number.isSafeInteger(run.routeRev))continue
    if(!bindings.has(run.memberId))bindings.set(run.memberId,await sessions(run.memberId))
    const row=bindings.get(run.memberId)
    if(row?.memberId!==run.memberId||row.currentSessionId!==run.sessionId||row.routeRev!==run.routeRev)continue
    const matches=row.sessions.filter(s=>s.current&&s.sessionId===run.sessionId)
    if(matches.length===1)observed.add(matches[0].providerId)
  }
  return list.map(({id,name,kind,exe,model})=>{
    if(kind==='fixture')return {id,name,source:'fixture',discovered:false,configuration:'fixture',
      login:'not_applicable',call:observed.has(id)?'fixture_succeeded':'fixture_only'}
    const configured=model||kind==='codex'&&exe&&catalog().configured
    return {id,name,source:'local',discovered:!!exe,configuration:configured?'model_configured':'unknown',
      login:'unknown',call:observed.has(id)?'succeeded_for_task':'unverified'}
  })
}

// Exercise the same prompt, dispatch, decode, stream and result transactions.
// Only this transport is synthetic. Its connection list has no executable,
// credentials, HTTP URL or fallback to adapters.call.
function offline(job,ms){
  return async(profile,{signal,stream})=>{
    need(profile.kind==='fixture','MODE_MISMATCH')
    const {s,t,p}=job
    const worker=p.members.find(m=>position(p,m)==='worker')
    const meta={
      brief:{acceptance:['离线验收'],domains:['测试'],designConfirmation:'none'},
      plan:{jobs:[{key:'fixture',to:worker?.name,task:'离线验证',acceptance:'完成验证',dependsOn:[],writes:[],environments:[]}]},
      delivery:s.l2Review?.stage==='final'?{action:'finish'}:{action:'submit',artifactSha256:'a'.repeat(64)},
      l2Delivery:{action:'observe'},l2Project:{action:'observe'},
      review:{submissionId:s.submissionId||t.activeSubmissionId,verdict:'pass'}
    }[s.kind]
    const text='离线测试连接 · '+profile.name+' · '+s.kind
    stream(text)
    await delay(ms,null,{signal})
    return meta?text+'\n\x60\x60\x60skylore\n'+JSON.stringify(meta)+'\n\x60\x60\x60':text
  }
}

function connection(config,options){
  const ms=Number.isSafeInteger(config.fixtureDelayMs)?Math.min(60000,Math.max(config.fixtureDelayMs,0)):350
  const identity={...options,nativeSource:state.nativeSource,secret:async()=>''}
  if(!config.fixture)return createAdapter(identity)
  return (job,api)=>createAdapter({...identity,call:offline(job,ms)})(job,api)
}
module.exports={profiles,connection,connectionDetails}
