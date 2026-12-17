'use strict'
// Windows client discovery and launch (OS-05). Native PE executables (.exe,
// .com) are started directly with shell:false. Command scripts are not passed
// to a shell: Node 24 refuses .bat/.cmd with shell:false and shell:true would
// concatenate a command line. Only recognised npm/cmd-shim wrappers that point
// at a local JavaScript entry are dispatched directly through node.exe with
// unmodified argv; every other .bat/.cmd/.ps1 is not listed as callable.
const fsDefault=require('node:fs'),path=require('node:path'),os=require('node:os')
const {spawn}=require('node:child_process')
const {check,error}=require('../common/errors')

const NATIVE_EXT=Object.freeze(['.exe','.com'])
const SHIM_EXT='.cmd'
const JS_EXT=Object.freeze(['.js','.mjs','.cjs'])
const MAX_SHIM_BYTES=64*1024

function envValue(env,name){
  const wanted=String(name).toLowerCase()
  if(!env||typeof env!=='object')return ''
  for(const key of Object.keys(env)){
    if(key.toLowerCase()!==wanted)continue
    const value=env[key]
    return value===undefined||value===null?'':String(value)
  }
  return ''
}

function createWindowsClients({
  fsImpl=fsDefault,
  pathImpl=process.platform==='win32'?path.win32:path,
  spawnImpl=spawn,
  env=process.env,
  homedir,
  execPath=process.execPath
}={}){
  const caseInsensitive=pathImpl.sep==='\\'
  const keyOf=value=>{
    const trimmed=String(value).replace(/[\\/]+$/,'')
    const normalized=pathImpl.normalize(trimmed)
    return caseInsensitive?normalized.toLowerCase():normalized
  }
  function homeDir(){
    if(typeof homedir==='function'){
      const value=homedir()
      if(value)return value
    }else if(homedir)return homedir
    return envValue(env,'USERPROFILE')||envValue(env,'HOME')||os.homedir()
  }
  function isFile(file){
    try{
      const st=fsImpl.statSync(file)
      return !!st&&typeof st.isFile==='function'&&st.isFile()
    }catch{return false}
  }
  function readShim(file,dir){
    let st
    try{st=fsImpl.statSync(file)}
    catch{return null}
    if(!st||!st.isFile()||Number(st.size)>MAX_SHIM_BYTES)return null
    let text
    try{text=String(fsImpl.readFileSync(file,'utf8'))}
    catch{return null}
    // npm/cmd-shim (and compatible) wrappers carry a node.js entry and %*.
    // A direct `@node "%~dp0\\target.js" %*` wrapper is also recognised.
    const template=/^\s*:find_dp0\s*$/im.test(text)&&/SET\s+dp0=%~dp0/im.test(text)&&/%_prog%/i.test(text)
    const lines=text.split(/\r?\n/)
    const calls=[]
    const npmLines=[
      /^@?echo\s+off$/i,/^goto\s+start$/i,/^:find_dp0$/i,/^set\s+dp0=%~dp0$/i,/^exit\s+\/b$/i,
      /^:start$/i,/^setlocal$/i,/^call\s+:find_dp0$/i,
      /^if\s+exist\s+"%dp0%\\node\.exe"\s+\($/i,
      /^set\s+"_prog=%dp0%\\node\.exe"$/i,/^\)\s*else\s*\($/i,/^set\s+"_prog=node"$/i,
      /^set\s+pathext=%pathext:;\.js;=;%$/i,/^\)$/i
    ]
    const directLines=[/^@?echo\s+off$/i]
    const npmCall=/^endlocal\s*&\s*goto\s+#_undefined_#\s+2>nul\s*\|\|\s*title\s+%comspec%\s*&\s*"%_prog%"\s+"(%dp0%|%~dp0)\\([^"%\r\n]+)"\s+%\*$/i
    const directCall=/^@?node(?:\.exe)?\s+"(%dp0%|%~dp0)\\([^"%\r\n]+)"\s+%\*$/i
    for(const raw of lines){
      const line=raw.trim()
      if(!line||/^(?:@?rem\b|::)/i.test(line))continue
      if(/%\*$/.test(line)){
        calls.push(line)
        continue
      }
      const allowed=template?npmLines:directLines
      if(!allowed.some(pattern=>pattern.test(line)))return null
    }
    if(calls.length!==1)return null
    const line=calls[0]
    const match=(template?npmCall:directCall).exec(line)
    if(!match)return null
    const relative=match[2]
    if(!JS_EXT.some(ext=>relative.toLowerCase().endsWith(ext)))return null
    if(!/^[^"%!^&|<>;`\r\n\0]+$/.test(relative))return null
    const segments=relative.split(/[\\/]+/)
    if(!segments.length||segments.some(part=>!part||part==='.'||part==='..'))return null
    const target=pathImpl.resolve(dir,...segments)
    const remainder=pathImpl.relative(dir,target)
    if(!remainder||remainder.startsWith('..')||pathImpl.isAbsolute(remainder))return null
    if(!isFile(target))return null
    const localNode=pathImpl.join(dir,'node.exe')
    return {
      kind:'node-shim',
      exe:file,
      dir,
      node:isFile(localNode)?localNode:execPath,
      script:target
    }
  }
  function classify(file){
    if(typeof file!=='string'||file.length===0||file.includes('\0'))return null
    if(!pathImpl.isAbsolute(file))return null
    if(!isFile(file))return null
    const ext=pathImpl.extname(file).toLowerCase()
    if(NATIVE_EXT.includes(ext))return {kind:'native',exe:file,dir:pathImpl.dirname(file)}
    if(ext===SHIM_EXT)return readShim(file,pathImpl.dirname(file))
    return null
  }
  function fallbackDirs(name,envSource){
    const home=homeDir()
    const systemRoot=envValue(envSource,'SystemRoot')||envValue(envSource,'windir')||'C:\\Windows'
    const localAppData=envValue(envSource,'LOCALAPPDATA')||pathImpl.join(home,'AppData','Local')
    const appData=envValue(envSource,'APPDATA')||pathImpl.join(home,'AppData','Roaming')
    const dirs=[
      pathImpl.join(home,'.local','bin'),
      pathImpl.join(localAppData,'Microsoft','WinGet','Links'),
      pathImpl.join(appData,'npm'),
      pathImpl.join(home,'.bun','bin'),
      pathImpl.join(home,'.npm-global','bin'),
      pathImpl.join(home,'scoop','shims'),
      pathImpl.join(home,'.local','share','codex','bin'),
      pathImpl.join(home,'.codex','bin'),
      pathImpl.join(systemRoot,'System32')
    ]
    if(name==='kimi')dirs.push(pathImpl.join(home,'.kimi','bin'))
    if(name==='dsh'){
      const programFiles=envValue(envSource,'ProgramFiles')
      const programFilesX86=envValue(envSource,'ProgramFiles(x86)')
      for(const base of [pathImpl.join(localAppData,'Programs'),programFiles,programFilesX86]){
        if(!base)continue
        for(const folder of ['DeepSeek Harness','deepseek-harness']){
          dirs.push(pathImpl.join(base,folder,'resources','runtime','cli','bin'))
          dirs.push(pathImpl.join(base,folder,'bin'))
        }
      }
    }
    return dirs
  }
  function searchDirs(name){
    const dirs=[]
    const pathValue=envValue(env,'PATH')
    for(const raw of pathValue.split(pathImpl.delimiter)){
      let entry=raw.trim()
      if(!entry)continue
      if(entry.length>=2&&entry.startsWith('"')&&entry.endsWith('"'))entry=entry.slice(1,-1)
      entry=entry.replace(/%([^%]+)%/g,(_,key)=>envValue(env,key))
      if(!pathImpl.isAbsolute(entry))continue
      dirs.push(entry)
    }
    dirs.push(...fallbackDirs(name,env))
    return dirs
  }
  function findCLI(name){
    check(typeof name==='string'&&name.length>0&&name.length<=255,'INVALID_INPUT')
    if(/[\\/]/.test(name)||name==='.'||name==='..'||name.includes('\0'))return ''
    const lower=name.toLowerCase()
    const candidates=NATIVE_EXT.concat(SHIM_EXT).some(ext=>lower.endsWith(ext))
      ?[name]
      :NATIVE_EXT.concat(SHIM_EXT).map(ext=>name+ext)
    const seen=new Set()
    for(const dir of searchDirs(name)){
      if(typeof dir!=='string'||!dir||!pathImpl.isAbsolute(dir))continue
      for(const candidate of candidates){
        const file=pathImpl.join(dir,candidate)
        const key=keyOf(file)
        if(seen.has(key))continue
        seen.add(key)
        if(classify(file))return file
      }
    }
    return ''
  }
  function executable(file){
    return classify(file)!==null
  }
  function spawnClient(exe,args,options={}){
    check(Array.isArray(args)&&args.every(value=>typeof value==='string'),'INVALID_ARGS')
    check(options&&typeof options==='object'&&!Array.isArray(options),'INVALID_OPTIONS')
    const info=classify(exe)
    if(!info)throw error('CLIENT_UNSUPPORTED')
    const {group,env:providedEnv,...rest}=options
    const env={...(providedEnv===undefined?process.env:providedEnv)}
    const pathKey=Object.keys(env).find(key=>key.toLowerCase()==='path')||'PATH'
    const existing=envValue(env,'PATH')
    const currentParts=existing?existing.split(pathImpl.delimiter).filter(Boolean):[]
    const seen=new Set()
    const merged=[]
    const push=dir=>{
      if(!dir||!pathImpl.isAbsolute(dir))return
      const key=keyOf(dir)
      if(seen.has(key))return
      seen.add(key)
      merged.push(dir)
    }
    push(pathImpl.dirname(exe))
    for(const raw of currentParts){
      const key=keyOf(raw.startsWith('"')&&raw.endsWith('"')?raw.slice(1,-1):raw)
      if(seen.has(key))continue
      seen.add(key)
      merged.push(raw)
    }
    for(const dir of fallbackDirs('',env))push(dir)
    for(const key of Object.keys(env)){
      if(key.toLowerCase()==='path'&&key!==pathKey)delete env[key]
    }
    env[pathKey]=merged.join(pathImpl.delimiter)
    let command=info.exe
    let argv=args
    if(info.kind==='node-shim'){
      command=info.node
      argv=[info.script,...args]
    }
    const spawnOptions={
      ...rest,
      env,
      shell:false,
      windowsHide:rest.windowsHide!==false
    }
    return spawnImpl(command,argv,spawnOptions)
  }
  return {findCLI,executable,spawnClient}
}

const defaultClients=createWindowsClients()
module.exports={
  createWindowsClients,
  findCLI:defaultClients.findCLI,
  executable:defaultClients.executable,
  spawnClient:defaultClients.spawnClient
}
