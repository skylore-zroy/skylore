#!/usr/bin/env node
'use strict'
// Local stdio peer only. No client, shell, tool, network or account access.
const fs=require('node:fs')
const path=require('node:path')
const argv=process.argv.slice(2),cwd=process.cwd()
if(!fs.existsSync(path.join(cwd,'.test-project')))process.exit(2)
const log=row=>fs.appendFileSync('received.jsonl',JSON.stringify(row)+'\n',{mode:0o600})
const send=packet=>console.log(JSON.stringify({jsonrpc:'2.0',...packet}))
const threadId='12345678-1234-4321-a321-123456789abc',turnId='isolated-turn'
const thread={id:threadId,cwd,status:{type:'idle'}}
log({argv,cwd,firstPath:process.env.PATH.split(path.delimiter)[0],codexHome:process.env.CODEX_HOME})
if(argv[0]==='held-pipe'){
  // Keep inherited pipes open, with a safety timeout for the regression run.
  process.on('SIGTERM',()=>process.exit(0))
  require('node:child_process').spawn(process.execPath,['-e',`
    process.on('SIGTERM',()=>{})
    console.log('ready')
    setTimeout(()=>process.exit(0),5000)
  `],{stdio:['ignore','inherit','inherit']})
}else if(argv[0]==='stubborn'){
  process.on('SIGTERM',()=>{})
  process.stdin.resume()
  console.log('ready')
  setTimeout(()=>process.exit(2),9000)
}else if(!['app-server','acp'].includes(argv[0])){
  const input=fs.readFileSync(0,'utf8')
  if(argv[0]==='fail'){
    console.error('error: not logged in, PRIVATE_FIXTURE_DATA')
    process.exit(1)
  }
  console.log(JSON.stringify({input,argv}))
}else{
  const acp=argv[0]==='acp'
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    const packet=JSON.parse(line),{id,method,params}=packet
    log(packet)
    const reply=result=>send({id,result})
    switch(method){
      case 'initialize':return reply(acp?{protocolVersion:1}:{})
      case 'initialized':return
      case 'session/new':return reply({sessionId:'isolated-session'})
      case 'session/prompt':{
        const request=(id,sessionId)=>send({id,method:'session/request_permission',params:{sessionId,
          options:[{kind:'allow_once',optionId:'once'},{kind:'allow_always',optionId:'always'}],
          toolCall:{title:'模拟工具',rawInput:{field:1}}}})
        request(91,'other-session')
        request(92,params.sessionId)
        return
      }
      case 'thread/read':return reply({thread})
      case 'thread/resume':return reply({thread,...(params.approvalPolicy?{approvalPolicy:params.approvalPolicy,
        approvalsReviewer:params.approvalsReviewer,sandbox:{type:'workspaceWrite'}}:{})})
      case 'turn/start':
        reply({turn:{id:turnId}})
        send({id:93,method:'item/commandExecution/requestApproval',
          params:{threadId,turnId,itemId:'test-item',command:'模拟命令',cwd,availableDecisions:['accept','decline']}})
        return
    }
    if(id===92){
      send({method:'session/update',params:{sessionId:'isolated-session',
        update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'ACP 离线结果'}}}})
      send({id:3,result:{stopReason:'end_turn'}})
    }else if(id===93){
      send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed',
        items:[{type:'agentMessage',phase:'final_answer',text:'原会话离线结果'}]}}})
    }
  })
}
