'use strict'
// Windows system adapter. All native side effects (ACL, CIM process queries,
// detached spawn, process kill) live here and can be injected in tests.
const fs=require('node:fs'),path=require('node:path')
const {spawn,spawnSync}=require('node:child_process')
const {check,error,codeOf}=require('./errors')
const ps=require('./powershell')
const scripts=require('./scripts')

function assertWindows(adapter){
  check(adapter&&adapter.platform==='win32','WINDOWS_REQUIRED')
  check(adapter.fs&&adapter.path&&typeof adapter.userSid==='function','WINDOWS_REQUIRED')
  return adapter
}

function parseSid(raw){
  const match=String(raw||'').match(/S-\d-\d+(?:-\d+)+/)
  return match?match[0]:null
}

function normalizeAcl(value){
  check(value&&typeof value==='object'&&!Array.isArray(value),'PS_BAD_JSON')
  const rules=Array.isArray(value.rules)?value.rules:(value.rules?[value.rules]:[])
  return {
    protected:value.protected===true,
    reparse:value.reparse===true,
    container:value.container===true,
    ownerSid:String(value.ownerSid||''),
    rules:rules.map(rule=>({
      sid:String(rule?.sid||''),
      type:String(rule?.type||''),
      rights:Number(rule?.rights),
      inherited:rule?.inherited===true
    }))
  }
}

function normalizeProcess(row){
  check(row&&typeof row==='object','PS_BAD_JSON')
  const pid=Number(row.pid),parentPid=Number(row.parentPid)
  check(Number.isInteger(pid)&&pid>1,'PS_BAD_JSON')
  check(Number.isInteger(parentPid)&&parentPid>=0,'PS_BAD_JSON')
  return {pid,parentPid,creationTime:String(row.creationTime||''),name:String(row.name||'')}
}

function createSystemAdapter(overrides={}){
  const platform=overrides.platform||process.platform
  const fsImpl=overrides.fs||fs
  const pathImpl=overrides.path||(platform==='win32'?path.win32:path)
  const spawnImpl=overrides.spawn||spawn
  const spawnSyncImpl=overrides.spawnSync||spawnSync
  const runProgramImpl=overrides.runProgram||ps.runProgram
  const runPowerShellImpl=overrides.runPowerShell||ps.runPowerShell
  const runPowerShellJsonImpl=overrides.runPowerShellJson||ps.runPowerShellJson
  const baseEnv=overrides.env||process.env
  let cachedSid=overrides.userSid&&typeof overrides.userSid==='string'?overrides.userSid:null

  function requireNative(){
    if(platform!=='win32')throw error('WINDOWS_REQUIRED')
  }
  function callPowerShell(script,options={}){
    return runPowerShellImpl(script,{
      platform,spawn:spawnSyncImpl,baseEnv,...options
    })
  }
  function callPowerShellJson(script,options={}){
    if(runPowerShellJsonImpl===ps.runPowerShellJson){
      const stdout=callPowerShell(script,options)
      check(stdout.trim().length>0,'PS_EMPTY_OUTPUT')
      try{return JSON.parse(stdout)}
      catch(e){throw error('PS_BAD_JSON',e)}
    }
    return runPowerShellJsonImpl(script,{platform,spawn:spawnSyncImpl,baseEnv,...options})
  }

  const adapter={
    platform,path:pathImpl,fs:fsImpl,windowsPaths:platform==='win32',
    userSid(){
      requireNative()
      if(typeof overrides.userSid==='function')return overrides.userSid()
      if(cachedSid)return cachedSid
      let raw=''
      try{
        raw=runProgramImpl(ps.whoamiPath(baseEnv),['/user','/fo','csv','/nh'],{
          platform,spawn:spawnSyncImpl,baseEnv
        })
      }catch{
        raw=callPowerShell(scripts.userSidScript())
      }
      const sid=parseSid(raw)
      check(sid,'USER_SID_UNAVAILABLE')
      cachedSid=sid
      return sid
    },
    hardenAcl(target/*,{kind}*/){
      requireNative()
      check(typeof target==='string'&&pathImpl.isAbsolute(target),'INVALID_PATH')
      callPowerShell(scripts.hardenAclScript(),{
        env:{SKYLORE_TARGET:target,SKYLORE_USER_SID:adapter.userSid()}
      })
      return true
    },
    readAcl(target){
      requireNative()
      check(typeof target==='string'&&pathImpl.isAbsolute(target),'INVALID_PATH')
      const parsed=callPowerShellJson(scripts.readAclScript(),{env:{SKYLORE_TARGET:target}})
      return normalizeAcl(parsed)
    },
    processInfo(pid){
      requireNative()
      check(Number.isInteger(pid)&&pid>0,'INVALID_PID')
      const raw=callPowerShellJson(scripts.processInfoScript(),{env:{SKYLORE_PID:String(pid)}})
      if(raw===null)return null
      const row=Array.isArray(raw)?raw[0]:raw
      if(!row)return null
      const info=normalizeProcess(row)
      return info.pid===pid?info:null
    },
    listProcesses(){
      requireNative()
      const raw=callPowerShellJson(scripts.listProcessesScript())
      const rows=Array.isArray(raw)?raw:(raw?[raw]:[])
      const out=[]
      for(const row of rows){
        try{out.push(normalizeProcess(row))}catch{}
      }
      return out
    },
    killProcess(pid){
      check(Number.isInteger(pid)&&pid>1,'INVALID_PID')
      if(pid===process.pid)throw error('PROCESS_PROTECTED')
      if(overrides.kill)return overrides.kill(pid)
      requireNative()
      process.kill(pid,'SIGKILL')
      return true
    },
    spawnDetached(command,args,options={}){
      requireNative()
      check(typeof command==='string'&&command.length>0,'COMMAND_REQUIRED')
      check(Array.isArray(args)&&args.every(x=>typeof x==='string'),'INVALID_ARGS')
      const child=spawnImpl(command,args,{
        cwd:options.cwd,env:options.env,
        stdio:'ignore',detached:true,windowsHide:true,shell:false
      })
      // Spawn failures are reported asynchronously; attach a sink so a bad
      // command cannot crash the caller before it checks child.pid.
      if(child&&typeof child.on==='function')child.on('error',()=>{})
      return child
    },
    sleep(ms){return new Promise(resolve=>setTimeout(resolve,ms))}
  }
  return adapter
}

let defaultInstance
function defaultAdapter(){
  if(!defaultInstance)defaultInstance=createSystemAdapter()
  return defaultInstance
}
function setDefaultAdapter(adapter){
  defaultInstance=adapter
  return defaultInstance
}

module.exports={assertWindows,createSystemAdapter,defaultAdapter,setDefaultAdapter,parseSid,normalizeAcl,normalizeProcess,codeOf}
