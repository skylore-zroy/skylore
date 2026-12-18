#!/usr/bin/env node
import fs from 'node:fs'
import client from '../src/l0/rpc-client.js'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomUUID,createHash} from 'node:crypto'
import {spawn} from 'node:child_process'
import {setTimeout as sleep} from 'node:timers/promises'
import local from '../src/l0/local.js'
import projectWake from '../src/l0/project-wake.js'
import briefSpec from '../src/l2/brief.js'
const {defaultHome,check,privateDir,readJSON,error,codeOf,exclusively}=local
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
const argv=process.argv.slice(2)
let fixture=false,noStart=false,headless=false,commandId=randomUUID(),home,attemptId
const usage=[
  'skylore [--home DIR] [--fixture] [--headless] [--no-start] [--id KEY] COMMAND',
  'connections | start | status | open DIR [NAME] | stop PROJECT | restart PROJECT | quit',
  'ask PROJECT TEXT | task PROJECT TEXT | read PROJECT TASK | receipt PROJECT KEY',
  'lead PROJECT JSON|- | mine PROJECT | wait PROJECT TASK | respond PROJECT TASK JSON|-',
  'lead JSON: {"goal":"目标","plan":"已定技术方向","acceptance":["验收标准"]} (goal and plan required)',
  'wake-bind PROJECT TASK | wake-status PROJECT TASK',
  'decide PROJECT TASK REVISION DECISION TEXT',
  'instances PROJECT | instance-add PROJECT TASK MEMBER NUMBER --user-approved',
  'sessions PROJECT MEMBER | approve PROJECT CHALLENGE | deny PROJECT CHALLENGE',
  'inbox PROJECT TASK | answer PROJECT TASK DECISION TEXT | sync PROJECT TASK',
  'send PROJECT TASK MEMBER[,MEMBER] TEXT | consult PROJECT TASK MEMBER TEXT',
  '--attempt ATTEMPT consult PROJECT TASK MEMBER TEXT   (active team member)',
  'reply PROJECT TASK MESSAGE | role PROJECT MEMBER | here [DIR]',
  'assess PROJECT NAME ROLE [TASK]',
  'remember PROJECT MEMBER KIND TOPIC TEXT | recall PROJECT MEMBER [QUERY]',
  'retire PROJECT MEMBER ENTRY REVISION REASON | history PROJECT MEMBER [QUERY]',
  'rpc OP JSON [PROJECT]    (use - to read JSON from stdin)',
  'l2.read | l2.send | l2.answer | l2.staff | l2.decide'
]
function origin(){
  return projectWake.origin(process.env)
}
function conversationRef(projectId){
  const source=origin()
  return source?createHash('sha256').update(JSON.stringify([source[0],projectId,source[1]])).digest('hex'):null
}
function input(value){
  try{
    const x=JSON.parse(value==='-'?fs.readFileSync(0,'utf8'):value)
    check(x&&typeof x==='object'&&!Array.isArray(x),'INVALID_INPUT')
    return x
  }catch{throw error('INVALID_INPUT')}
}
function rpc(...args){
  return client.rpc({home,fixture,commandId},...args)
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
  const index=()=>readJSON(path.join(home,'runtime-index.json'),{quitGeneration:0,fixture})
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
          check(index().fixture===fixture,'MODE_MISMATCH')
          const bundle=path.join(root,'..','构建','Skylore-L2.app','Contents','MacOS','Skylore-L2')
          check(headless||fs.existsSync(bundle),'BUILD_DOCK_FIRST')
          const exe=headless?process.execPath:bundle
          const args=headless?[path.join(root,'src/l0/daemon.js')]:['--background','--home',home]
          if(fixture)args.push('--fixture')
          const env={...process.env,SKYLORE_HOME:home,SKYLORE_START_GENERATION:String(expected)}
          for(const k of ['SKYLORE_CONVERSATION_ID','CLAUDE_CODE_SESSION_ID','CODEX_THREAD_ID','DSH_SESSION_ID'])delete env[k]
          const child=spawn(exe,args,{cwd:root,detached:true,stdio:'ignore',env})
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
    else if(flag==='--attempt'){check(argv[0],'INVALID_TARGET');attemptId=argv.shift()}
    else if(flag==='--id'){check(argv[0],'COMMAND_ID_REQUIRED');commandId=argv.shift()}
    else if(flag==='--help')return usage
    else throw error('INVALID_FLAG')
  }
  const cmd=argv.shift()
  if(attemptId)check(cmd==='consult','INVALID_TARGET')
  if(!cmd||cmd==='help')return usage
  // Read stdin exactly once, before any process start or workspace reopen.
  const lead=cmd==='lead'?input(argv[1]):null
  if(lead)lead.plan=briefSpec.plan(lead.plan)
  check(!fixture||process.env.SKYLORE_HOME,'TEST_HOME_REQUIRED')
  if(cmd==='connections'){
    const {profiles}=await import('../src/l0/host-connection.js')
    return profiles(fixture).filter(p=>fixture||p.exe).map(({id,name})=>({id,name}))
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
    if(!await online())return {state:'offline'}
    const stopped=await rpc('runtime.quit',{source:'cli'})
    const deadline=Date.now()+32000
    do {
      const last=readJSON(path.join(home,'last-stop.json'))
      if(last?.operationId===stopped.operationId && !fs.existsSync(path.join(home,'runtime.json'))){
        check(last.released,'STOP_FAILED')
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
  // A running older Dock can keep executing while the new CLI observes its
  // authenticated event stream. This bridge ends with that exact daemon.
  if(cmd==='wake-listen'){
    check(!status.projectWake&&status.instanceId===argv[0]&&!fixture,'STALE_INSTANCE')
    const unlock=exclusively(path.join(home,'wake-listener.lock'))
    try{
      const monitor=new projectWake.Monitor(home,(p,taskId)=>rpc('task.read',{taskId},p.projectId,p.workerEpoch))
      let frame=status
      while(frame.state==='ready'&&frame.instanceId===status.instanceId){
        await monitor.scan(frame.projects)
        const next=await rpc('events.subscribe',{cursor:frame.cursor})
        if(frame.cursor.seq!==next.cursor.seq)await sleep(300)
        frame=next
      }
    }finally{unlock()}
    return {stopped:true}
  }
  if(cmd==='open'){
    check(argv[0],'ROOT_REQUIRED')
    return rpc('project.open',{root:path.resolve(argv[0]),name:argv[1]})
  }
  const projectId=cmd==='rpc'?argv[2]:argv[0]
  let p=status.projects.find(row=>row.projectId===projectId)
  check(p,'NO_PROJECT')
  if(['ask','task','lead'].includes(cmd)&&p.state==='closed'&&mayStart)p=await rpc('project.open',{projectId})
  const send=(op,data={})=>rpc(op,data,projectId,p.workerEpoch)
  async function bindWake(taskId){
    const task=await send('task.read',{taskId})
    const source=origin()
    projectWake.register(home,projectId,task,source)
    if(projectWake.providerOf(source)==='dsh')return projectWake.report(home,projectId,taskId)
    if(status.projectWake)await rpc('wake.refresh')
    else if(!fixture){
      const env={...process.env,SKYLORE_HOME:home}
      for(const k of ['CODEX_THREAD_ID','CLAUDE_CODE_SESSION_ID','SKYLORE_CONVERSATION_ID','DSH_SESSION_ID'])delete env[k]
      const child=spawn(process.execPath,[fileURLToPath(import.meta.url),'--no-start','wake-listen',status.instanceId],
        {detached:true,cwd:root,env,stdio:'ignore'})
      await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject)})
      child.unref()
    }
    return projectWake.report(home,projectId,taskId)
  }
  switch(cmd){
    case 'rpc':{
      const payload=JSON.parse(argv[1]==='-'?fs.readFileSync(0,'utf8'):argv[1]||'{}')
      const result=await send(argv[0],payload)
      if(noStart&&!fixture&&process.env.SKYLORE_BOARD_ACTIVITY==='1'&&
          argv[0]==='task.command'&&payload?.op==='progress.read'&&payload.projectId===p.projectId){
        try{(await import('../src/l0/native-progress.js')).default.observe(p,result)}catch{}
      }
      if(noStart&&!fixture&&process.env.SKYLORE_BOARD_CHAT==='1'&&argv[0]==='task.read'&&
         result.taskId===payload.taskId){
        try{(await import('../src/l0/board-chat.js')).default.attach(p,result)}catch{}
      }
      return result
    }
    case 'stop':return send('project.stop')
    case 'restart':return send('project.restart')
    case 'read':return send('task.read',{taskId:argv[1]})
    case 'wake-bind':return bindWake(argv[1])
    case 'wake-status':return projectWake.report(home,projectId,argv[1])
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
    case 'instances':return send('instances.list')
    case 'instance-add':{
      check(argv.length===5&&argv[4]==='--user-approved','USER_APPROVAL_REQUIRED')
      const matches=p.members.filter(m=>m.name===argv[2])
      const m=p.members.find(m=>m.id===argv[2])||(matches.length===1&&matches[0])
      check(m,matches.length>1?'NAME_CONFLICT':'NOT_FOUND')
      const number=Number(argv[3])
      check(Number.isSafeInteger(number)&&number>=2,'INVALID_INPUT')
      return send('instances.add',{taskId:argv[1],memberId:m.id,number,bindingRev:m.bindingRev,origin:origin(),approved:true})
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
      // A native Project reads its own receipt. No other conversation can
      // claim this identity just by passing a member name.
      const ref=conversationRef(projectId)
      const fromProject=ref&&p.tasks?.some(t=>t.taskId===taskId&&t.caller?.ref===ref)
      const sender=attemptId?{attemptId}:fromProject?{ref}:{}
      const accepted=await send('l2.send',{taskId,memberIds,text,...sender})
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
        const {goal,...brief}=lead
        text=goal
        caller={...brief,ref:conversationRef(projectId)}
      }else text=argv[1]==='-'?fs.readFileSync(0,'utf8'):argv.slice(1).join(' ')
      check(typeof text==='string'&&text.trim(),'TEXT_REQUIRED')
      const payload={text,caller,memberId:p.managerId,bindingRev:manager.bindingRev,
        ...(cmd==='ask'?{intent:'question'}:{intent:'new_task',startIntent:'explicit_action'})}
      const receipt=await send('task.command',{v:2,type:'command',op:'inbox.submit',commandId,projectId,viewId:p.viewId,payload})
      if(cmd==='lead'&&receipt.committed&&receipt.taskId&&projectWake.providerOf(origin())){
        try{await bindWake(receipt.taskId)}
        catch(e){return {...receipt,wakeError:codeOf(e)}}
      }
      return receipt
    }
    default:throw error('UNSUPPORTED_COMMAND')
  }
}
try{console.log(JSON.stringify({ok:true,data:await main()}))}
catch(e){
  const hint=e.code==='PLAN_REQUIRED'?'lead 必须提供非空字符串 plan，写明已定技术方向。':undefined
  console.log(JSON.stringify({ok:false,error:offline(e)?'OFFLINE':codeOf(e),hint,commandId,committed:e.committed}))
  process.exitCode=1
}
