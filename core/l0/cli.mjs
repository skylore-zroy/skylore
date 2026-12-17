#!/usr/bin/env node
import fs from 'node:fs'
import platform from '../src/platform/index.js'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomUUID,createHash} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import local from '../src/l0/local.js'
const {defaultHome,check,privateDir,readJSON,readIndex,encode,receive,error,codeOf,endpoint,exclusively}=local
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
const argv=process.argv.slice(2)
let fixture=false,noStart=false,headless=false,commandId=randomUUID(),home
const usage=[
  'skylore [--home DIR] [--fixture] [--headless] [--no-start] [--id KEY] COMMAND',
  'connections | start | status | open DIR [NAME] | stop PROJECT | restart PROJECT | quit',
  'connections --details [PROJECT TASK]    (read-only, never invokes a model)',
  'ask PROJECT TEXT | task PROJECT TEXT | read PROJECT TASK | receipt PROJECT KEY',
  'lead PROJECT JSON|- | mine PROJECT | wait PROJECT TASK | respond PROJECT TASK JSON|-',
  'decide PROJECT TASK REVISION DECISION TEXT',
  'sessions PROJECT MEMBER | approve PROJECT CHALLENGE | deny PROJECT CHALLENGE',
  'inbox PROJECT TASK | answer PROJECT TASK DECISION TEXT | sync PROJECT TASK',
  'send PROJECT TASK MEMBER[,MEMBER] TEXT | consult PROJECT TASK MEMBER TEXT',
  'reply PROJECT TASK MESSAGE | role PROJECT MEMBER | here [DIR]',
  'assess PROJECT NAME ROLE [TASK]',
  'remember PROJECT MEMBER KIND TOPIC TEXT | recall PROJECT MEMBER [QUERY]',
  'retire PROJECT MEMBER ENTRY REVISION REASON | history PROJECT MEMBER [QUERY]',
  'rpc OP JSON [PROJECT]    (use - to read JSON from stdin)',
  'l2.read | l2.send | l2.answer | l2.staff | l2.decide'
]
function conversationRef(projectId){
  for(const name of ['SKYLORE_CONVERSATION_ID','CLAUDE_CODE_SESSION_ID','CODEX_THREAD_ID']){
    const id=process.env[name]
    if(id)return createHash('sha256').update(JSON.stringify([name,projectId,id])).digest('hex')
  }
  return null
}
function input(value){
  try{
    const x=JSON.parse(value==='-'?fs.readFileSync(0,'utf8'):value)
    check(x&&typeof x==='object'&&!Array.isArray(x),'INVALID_INPUT')
    return x
  }catch{throw error('INVALID_INPUT')}
}
async function rpc(op,payload={},projectId,workerEpoch,expectedInstance){
  const record=endpoint(home)
  const {secret,instanceId,fixture:isFixture}=record
  check(fixture===isFixture,'MODE_MISMATCH')
  if(expectedInstance)check(expectedInstance===instanceId,'STALE_INSTANCE')
  const requestId=randomUUID()
  const bytes=encode({v:1,type:'request',requestId,auth:secret,instanceId,
    commandId,op,projectId,workerEpoch,payload})
  return new Promise((resolve,reject)=>{
    const client=platform.connect(record)
    let wrote=false,done=false
    const fail=e=>{
      if(done)return
      done=true;client.destroy()
      reject(wrote?error('DELIVERY_UNKNOWN'):e)
    }
    client.setTimeout(36000,()=>fail(error('TIMEOUT')))
    client.on('error',fail)
    client.on('end',()=>fail(error('OFFLINE')))
    client.on('close',()=>fail(error('OFFLINE')))
    client.on('connect',()=>{wrote=true;client.write(bytes)})
    receive(client,reply=>{
      if(!reply||reply.requestId!==requestId||reply.instanceId!==instanceId)return fail(error('BAD_REPLY'))
      done=true;client.end()
      if(!reply.ok)return reject(Object.assign(error(reply.error),{committed:reply.committed}))
      resolve(reply.data)
    })
  })
}
function offline(e){return ['OFFLINE','ENOENT','ECONNREFUSED'].includes(e.code)}
async function online(){
  try{return await rpc('status.read')}
  catch(e){if(!offline(e))throw e}
}
async function ensure(launch) {
  const old=await online()
  if(old?.state==='ready')return old
  if(old?.state==='stopping')throw error('STOPPING')
  if(!old&&!launch)throw error('OFFLINE')
  const until=Date.now()+27000
  const index=()=>readIndex(home,fixture)
  const expected=index().quitGeneration
  let release,started=false,startError
  try{
    while(Date.now()<until){
      const status=await online()
      if(status?.state==='ready')return status
      if(status?.state==='stopping'||index().quitGeneration!==expected)throw error('STALE_START')
      if(startError)throw startError
      if(!status&&!started&&launch){
        try{release=exclusively(path.join(home,'launch.lock'))}
        catch(e){if(e.code!=='LOCKED')throw e}
        if(release){
          if(await online()){release();release=undefined;continue}
          check(index().quitGeneration===expected,'STALE_START')
          const env={...process.env,SKYLORE_HOME:home,SKYLORE_START_GENERATION:String(expected)}
          // Node omits undefined entries. Keep the keys masked even if a
          // launcher overlays the supplied environment on its own defaults.
          for(const k of ['SKYLORE_CONVERSATION_ID','CLAUDE_CODE_SESSION_ID','CODEX_THREAD_ID'])env[k]=undefined
          const child=platform.launch({root,home,fixture,headless,env})
          child.once('error',e=>{startError=e})
          child.once('exit',code=>{if(code)startError=error('START_FAILED')})
          child.unref();started=true
        }
      }
      await sleep(65)
    }
    throw error('START_TIMEOUT')
  }finally{release?.()}
}
async function main(){
  while(argv[0]?.startsWith('--')){
    const flag=argv.shift()
    if(flag==='--home'){check(argv[0],'INVALID_HOME');process.env.SKYLORE_HOME=path.resolve(argv.shift())}
    else if(flag==='--fixture')fixture=true
    else if(flag==='--headless')headless=true
    else if(flag==='--no-start')noStart=true
    else if(flag==='--id'){check(argv[0],'COMMAND_ID_REQUIRED');commandId=argv.shift()}
    else if(flag==='--help')return usage
    else throw error('INVALID_FLAG')
  }
  const cmd=argv.shift()
  if(!cmd||cmd==='help')return usage
  check(!fixture||process.env.SKYLORE_HOME,'TEST_HOME_REQUIRED')
  if(cmd==='connections'){
    const {profiles,connectionDetails}=await import('../src/l0/host-connection.js')
    const list=profiles(fixture)
    if(argv[0]!=='--details')return list.filter(p=>fixture||p.exe).map(({id,name})=>({id,name}))
    if(argv.length===1)return connectionDetails(list)
    const [,projectId,taskId]=argv
    check(argv.length===3&&projectId&&taskId,'INVALID_INPUT')
    home=defaultHome()
    try{home=privateDir(home,false)}catch(e){if(e.code==='ENOENT')throw error('OFFLINE');throw e}
    const status=await online()
    check(status,'OFFLINE')
    const project=status.projects.find(p=>p.projectId===projectId)
    check(project,'NO_PROJECT')
    const read=(op,payload)=>rpc(op,payload,projectId,project.workerEpoch,status.instanceId)
    const task=await read('task.read',{taskId})
    check(task.taskId===taskId,'BAD_REPLY')
    return connectionDetails(list,{task,sessions:memberId=>read('sessions.list',{memberId})})
  }
  const mayStart=!noStart&&['start','open','ask','task','lead'].includes(cmd)
  home=defaultHome()
  try{home=privateDir(home,mayStart)}
  catch(e){if(e.code!=='ENOENT')throw e}
  if(cmd==='status')return await online()||{state:'offline',projects:[]}
  if(cmd==='here'){
    const folder=fs.realpathSync.native(argv[0]||process.cwd())
    const status=await online()
    let dir=folder
    while(true){
      const project=status?.projects.find(p=>p.root===dir)
      if(project)return {projectId:project.projectId,root:project.root,state:project.state,name:project.name}
      if(fs.existsSync(path.join(dir,'.skylore','team-v2.json')))return {root:dir,state:'closed'}
      if(path.dirname(dir)===dir)break
      dir=path.dirname(dir)
    }
    return {state:'unregistered',proposal:{root:folder,name:path.basename(folder)}}
  }
  if(cmd==='quit'){
    const active=await online()
    if(!active)return {state:'offline'}
    const stopped=await rpc('runtime.quit',{source:'cli'},undefined,undefined,active.instanceId)
    const deadline=Date.now()+32000
    do {
      const last=readJSON(path.join(home,'last-stop.json'))
      if(last?.operationId===stopped.operationId && !fs.existsSync(path.join(home,'runtime.json'))){
        check(last.instanceId===active.instanceId&&last.quitGeneration===stopped.quitGeneration&&
          last.released===true&&Array.isArray(last.unconfirmed)&&!last.unconfirmed.length,'STOP_FAILED')
        return last
      }
      await sleep(80)
    }while(Date.now()<deadline)
    throw error('DRAIN_PENDING')
  }
  if(cmd==='rpc'&&!argv[2]){
    const payload=JSON.parse(argv[1]==='-'?fs.readFileSync(0,'utf8'):argv[1]||'{}')
    return rpc(argv[0],payload)
  }
  const status=await ensure(mayStart)
  if(cmd==='start')return status
  if(cmd==='open'){
    check(argv[0],'ROOT_REQUIRED')
    return rpc('project.open',{root:path.resolve(argv[0]),name:argv[1]})
  }
  const projectId=cmd==='rpc'?argv[2]:argv[0]
  let p=status.projects.find(row=>row.projectId===projectId)
  check(p,'NO_PROJECT')
  if(['ask','task','lead'].includes(cmd)&&p.state==='closed'&&mayStart)p=await rpc('project.open',{projectId})
  const send=(op,data={})=>rpc(op,data,projectId,p.workerEpoch)
  switch(cmd){
    case 'rpc':return send(argv[0],JSON.parse(argv[1]==='-'?fs.readFileSync(0,'utf8'):argv[1]||'{}'))
    case 'stop':return send('project.stop')
    case 'restart':return send('project.restart')
    case 'read':return send('task.read',{taskId:argv[1]})
    case 'mine':{
      const ref=conversationRef(projectId)
      if(!ref)return {state:'task_id_required',tasks:[]}
      return send('l2.mine',{ref})
    }
    case 'respond':return send('l2.respond',{...input(argv[2]),taskId:argv[1],ref:conversationRef(projectId)})
    case 'decide':return send('task.command',{v:2,type:'command',op:'decision.answer',commandId,projectId,viewId:p.viewId,
      payload:{taskId:argv[1],planRev:Number(argv[2]),decisionId:argv[3],text:argv[4]==='-'?fs.readFileSync(0,'utf8'):argv.slice(4).join(' ')}})
    case 'wait':{
      let cursor=status.cursor
      const deadline=Date.now()+24000
      for(;;){
        const task=await send('task.read',{taskId:argv[1]})
        const pending=p.approvals?.filter(x=>!x.taskId||x.taskId===argv[1])||[]
        if(task.paused||task.pendingDecision||task.projectRequests?.length||pending.length||task.result||
          task.attempts.some(a=>a.status==='unknown')||Date.now()>=deadline)return {...task,approvals:pending}
        const next=await rpc('events.subscribe',{cursor})
        if(next.state!=='ready'||next.cursor.seq===cursor.seq)return send('task.read',{taskId:argv[1]})
        cursor=next.cursor
        p=next.projects.find(x=>x.projectId===projectId)
        check(p&&p.state!=='closed'&&p.state!=='crashed','PROJECT_OFFLINE')
      }
    }
    case 'role':return send('l2.startup',{member:argv[1]})
    case 'assess':return send('l2.assess',{name:argv[1],role:argv[2],taskId:argv[3]})
    case 'recall':case 'history':return send('l2.recall',{member:argv[1],history:cmd==='history',query:argv.slice(2).join(' ')})
    case 'remember':return send('l2.remember',{member:argv[1],kind:argv[2],topic:argv[3],
      text:argv[4]==='-'?fs.readFileSync(0,'utf8'):argv.slice(4).join(' ')})
    case 'retire':return send('l2.remember',{member:argv[1],id:argv[2],revision:Number(argv[3]),
      action:'retire',reason:argv.slice(4).join(' ')})
    case 'inbox':return send('l2.read',{taskId:argv[1]})
    case 'sync':return send('l2.sync',{taskId:argv[1]})
    case 'reply':return send('l2.receipt',{taskId:argv[1],messageId:argv[2]})
    case 'send':case 'consult':{
      const taskId=argv[1],targets=String(argv[2]||'').split(',')
      const memberIds=targets.map(name=>{
        const rows=p.members.filter(m=>m.id===name||m.name===name)
        check(rows.length===1,'INVALID_TARGET')
        return rows[0].id
      })
      check(cmd!=='consult'||memberIds.length===1,'INVALID_TARGET')
      const text=argv[3]==='-'?fs.readFileSync(0,'utf8'):argv.slice(3).join(' ')
      const accepted=await send('l2.send',{taskId,memberIds,text})
      if(cmd==='send')return accepted
      let cursor=status.cursor
      do{
        const result=await send('l2.receipt',{taskId,messageId:accepted.messageId})
        if(!['starting','running','queued'].includes(result.state))return {...accepted,...result}
        const next=await rpc('events.subscribe',{cursor})
        if(next.state!=='ready'||next.cursor.seq===cursor.seq)return {...accepted,...result}
        cursor=next.cursor
      }while(true)
    }
    case 'answer':return send('l2.answer',{taskId:argv[1],id:argv[2],text:argv[3]==='-'?fs.readFileSync(0,'utf8'):argv.slice(3).join(' ')})
    case 'receipt':return send('command.read',{commandId:argv[1]})
    case 'sessions':return send('sessions.list',{memberId:argv[1]})
    case 'approve':case 'deny':return send('approval.respond',{challengeId:argv[1],approve:cmd==='approve'})
    case 'lead':case 'ask':case 'task':{
      const manager=p.members.find(m=>m.id===p.managerId)
      check(manager && p.viewId,'PROJECT_OFFLINE')
      let text,caller
      if(cmd==='lead'){
        check(p.l2,'L2_NOT_ENABLED')
        const {goal,...brief}=input(argv[1])
        text=goal
        caller={...brief,ref:conversationRef(projectId)}
      }else text=argv[1]==='-'?fs.readFileSync(0,'utf8'):argv.slice(1).join(' ')
      check(typeof text==='string'&&text.trim(),'TEXT_REQUIRED')
      const payload={text,caller,memberId:p.managerId,bindingRev:manager.bindingRev,
        ...(cmd==='ask'?{intent:'question'}:{intent:'new_task',startIntent:'explicit_action'})}
      return send('task.command',{v:2,type:'command',op:'inbox.submit',commandId,projectId,viewId:p.viewId,payload})
    }
    default:throw error('UNSUPPORTED_COMMAND')
  }
}
try{console.log(JSON.stringify({ok:true,data:await main()}))}
catch(e){
  console.log(JSON.stringify({ok:false,error:offline(e)?'OFFLINE':codeOf(e),commandId,committed:e.committed}))
  process.exitCode=1
}
