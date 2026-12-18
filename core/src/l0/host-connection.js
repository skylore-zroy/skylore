'use strict'

const {setTimeout:delay}=require('node:timers/promises')
const {need,position}=require('../v2/common')
const {createAdapter}=require('../v2/adapter')
const {builtins}=require('../connect')
const state=require('./state')
const {memberAccess}=require('../core')
const {readJSON}=require('./local')
const path=require('node:path')

// Only a private, user-owned runtime preference can opt into this default.
// Never take it from a team template, imported project or agent message.
function accessPolicy({home,fixture}){
  const full=!fixture&&readJSON(path.join(home,'execution.json'))?.defaultAccess==='full'
  return (p,m,profile)=>{
    const access=memberAccess(p,m)
    if(!full||access!=='native'||m.access!=null||m.provider==='codex'&&p.codexAccess!=null)return access
    return ['codex','claude','dsh','kimiLocal','acp'].includes(profile?.kind)?'full':access
  }
}

function profiles(fixture){
  return fixture?[
    {id:'fixture',name:'离线连接 A',kind:'fixture',model:'modelA'},
    {id:'fixtureB',name:'离线连接 B',kind:'fixture',model:'modelB'}
  ]:builtins().filter(p=>p.kind!=='echo')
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
      delivery:s.l2Review?.stage==='final'?{action:'finish'}:
        ['solution','repair'].includes(s.l2Review?.stage)?{action:'rework',affected:s.l2Review.keys}:
          {action:'submit',artifactSha256:'a'.repeat(64)},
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
module.exports={profiles,connection,accessPolicy}
