'use strict'
// Thin, testable wrapper around the built-in Windows PowerShell 5.1 binary.
// The executable path is absolute (no PATH lookup), stdin carries the script,
// and Unicode values only travel through environment variables.
const path=require('node:path')
const {spawnSync}=require('node:child_process')
const {check,error,codeOf}=require('./errors')

function systemRoot(env=process.env){
  return env.SystemRoot||env.windir||'C:\\Windows'
}
function powershellPath(env=process.env){
  return path.win32.join(systemRoot(env),'System32','WindowsPowerShell','v1.0','powershell.exe')
}
function whoamiPath(env=process.env){
  return path.win32.join(systemRoot(env),'System32','whoami.exe')
}

function outputText(value){
  if(Buffer.isBuffer(value))return value.toString('utf8')
  return value==null?'':String(value)
}

function asciiOnly(script){
  return typeof script==='string'&&/^[\x00-\x7F]*$/.test(script)
}

function runPowerShell(script,{
  env={},timeoutMs=20000,maxBuffer=2*1024*1024,platform=process.platform,
  spawn=spawnSync,exe=powershellPath(),baseEnv=process.env
}={}){
  check(platform==='win32','WINDOWS_REQUIRED')
  check(asciiOnly(script),'PS_SCRIPT_NOT_ASCII')
  const merged={...baseEnv}
  for(const [key,value] of Object.entries(env)){
    if(value!==undefined&&value!==null)merged[key]=String(value)
  }
  // -EncodedCommand avoids stdin code-page and line-continuation ambiguity and
  // is supported by Windows PowerShell 5.1. The script is ASCII, so Unicode
  // values never enter the encoded command; they stay in env variables.
  const encoded=Buffer.from(script,'utf16le').toString('base64')
  check(encoded.length<=24000,'PS_SCRIPT_TOO_LONG')
  const result=spawn(exe,[
    '-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',encoded
  ],{
    encoding:'utf8',windowsHide:true,timeout:timeoutMs,maxBuffer,env:merged
  })
  if(result.error){
    throw error(result.error.code==='ETIMEDOUT'?'PS_TIMEOUT':'PS_FAILED',result.error)
  }
  if(result.status!==0){
    const e=error('PS_FAILED')
    e.status=result.status
    e.stderr=outputText(result.stderr).slice(0,2000)
    throw e
  }
  return outputText(result.stdout)
}

function runPowerShellJson(script,options={}){
  const stdout=runPowerShell(script,options)
  check(stdout.trim().length>0,'PS_EMPTY_OUTPUT')
  try{return JSON.parse(stdout)}
  catch(e){throw error('PS_BAD_JSON',e)}
}

function runProgram(exe,args,{timeoutMs=10000,platform=process.platform,spawn=spawnSync,baseEnv=process.env}={}){
  check(platform==='win32','WINDOWS_REQUIRED')
  const result=spawn(exe,args,{encoding:'utf8',windowsHide:true,timeout:timeoutMs,maxBuffer:1024*1024,env:baseEnv})
  if(result.error)throw error(result.error.code==='ETIMEDOUT'?'PS_TIMEOUT':'EXEC_FAILED',result.error)
  if(result.status!==0){
    const e=error('EXEC_FAILED')
    e.status=result.status
    e.stderr=outputText(result.stderr).slice(0,2000)
    throw e
  }
  return outputText(result.stdout)
}

module.exports={systemRoot,powershellPath,whoamiPath,asciiOnly,runPowerShell,runPowerShellJson,runProgram,codeOf}
