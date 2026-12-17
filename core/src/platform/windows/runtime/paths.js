'use strict'
// Windows path rules used before touching the filesystem. File operations
// themselves always use the adapter's path module for the host that runs them;
// path validation here is Windows-specific and independent of the host.
const path=require('node:path'),os=require('node:os')
const {check,error}=require('./errors')

const reserved=/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/iu
const invalidChars=/[<>:"|?*\x00-\x1f]/u

function pathImpl(platform){return platform==='win32'?path.win32:path}

// Simulated adapters on POSIX hosts set windowsPaths=false; real Windows
// adapters and Windows-path helpers use win32 normalization.
function platformFor(adapter){
  return adapter&&adapter.windowsPaths===false?'posix':'win32'
}

function defaultHome({env=process.env,homedir=os.homedir(),platform=process.platform,cwd=process.cwd()}={}){
  const p=pathImpl(platform)
  const raw=env.SKYLORE_HOME&&env.SKYLORE_HOME.length
    ?env.SKYLORE_HOME
    :p.join(homedir,'.skylore','l2-development')
  return p.resolve(cwd,raw)
}

function assertWindowsPath(value,{allowUnc=true,allowExtended=false}={}){
  check(typeof value==='string'&&value.length>0&&value.length<=32767,'INVALID_PATH')
  check(!value.includes('\0'),'INVALID_PATH')
  if(/^\\\\[?.]\\/.test(value)){
    check(allowExtended,'INVALID_PATH')
    return true
  }
  let rest
  if(/^[A-Za-z]:/.test(value)){
    check(value[2]==='\\'||value[2]==='/','INVALID_PATH')
    rest=value.slice(3)
  }else if(/^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(value)){
    check(allowUnc,'INVALID_PATH')
    // Skip the server and share components after the UNC prefix.
    const parts=value.slice(2).split(/[\\/]+/)
    check(parts[0]&&parts[1],'INVALID_PATH')
    rest=parts.slice(2).join('\\')
  }else check(false,'INVALID_PATH')
  const parts=rest.split(/[\\/]+/).filter(Boolean)
  for(const part of parts){
    check(part!=='.'&&part!=='..','INVALID_PATH')
    check(!/[ .]$/.test(part),'INVALID_PATH')
    check(!invalidChars.test(part),'INVALID_PATH')
    check(!reserved.test(part),'INVALID_PATH')
  }
  return true
}

function normalizeWindowsPath(value){
  assertWindowsPath(value)
  let out=path.win32.normalize(value)
  // path.win32.normalize keeps a trailing separator on directories only when
  // the input had a root; remove one for stable keys except for drive roots.
  if(!/^[A-Za-z]:\\$/.test(out)&&out.endsWith('\\'))out=out.slice(0,-1)
  return out
}

function homeKey(home,platform='win32'){
  check(typeof home==='string'&&home.length>0&&!home.includes('\0'),'INVALID_HOME')
  if(platform==='win32'){
    const normalized=normalizeWindowsPath(home).normalize('NFC').toLowerCase()
    return normalized
  }
  const normalized=path.posix.normalize(home).replace(/\/+$/,'')||'/'
  return normalized.normalize('NFC')
}

function samePath(a,b,{platform='win32'}={}){
  if(typeof a!=='string'||typeof b!=='string'||!a||!b)return false
  if(platform==='win32'){
    try{return homeKey(a,'win32')===homeKey(b,'win32')}catch{return false}
  }
  return path.posix.resolve(a)===path.posix.resolve(b)
}

// Compare a returned realpath with the requested path. Windows canonical
// paths differ only in case and extended-length prefix from what callers pass.
function sameRealPath(requested,resolved,{platform='win32'}={}){
  if(platform!=='win32')return requested===resolved
  const strip=x=>x.replace(/^\\\\\?\\UNC\\/i,'\\\\').replace(/^\\\\\?\\/i,'')
  try{
    return homeKey(strip(requested),'win32')===homeKey(strip(resolved),'win32')
  }catch{return false}
}

function isInside(parent,child,{platform='win32'}={}){
  const p=pathImpl(platform)
  let rel
  try{rel=p.relative(p.resolve(parent),p.resolve(child))}
  catch{return false}
  return rel===''||(rel!=='..'&&!rel.startsWith('..'+p.sep)&&!p.isAbsolute(rel))
}

module.exports={defaultHome,assertWindowsPath,normalizeWindowsPath,homeKey,samePath,sameRealPath,isInside,pathImpl,platformFor,reserved,invalidChars}
