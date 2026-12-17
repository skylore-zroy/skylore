'use strict'
// Private directory/file checks for native Windows. Permissions are enforced
// with a protected DACL (no inheritance, only current user + SYSTEM +
// Administrators, full control) and rejected unless the DACL verifies.
const path=require('node:path')
const {randomUUID}=require('node:crypto')
const {check,error}=require('./errors')
const paths=require('./paths')
const {assertWindows,defaultAdapter}=require('./adapters')

const SYSTEM_SID='S-1-5-18'
const ADMINISTRATORS_SID='S-1-5-32-544'
const FULL_CONTROL_MASK=0x1f01ff // FileSystemRights.FullControl = 2032127

function stripExtended(value){
  return String(value).replace(/^\\\\\?\\UNC\\/i,'\\\\').replace(/^\\\\\?\\/i,'')
}

function verifyAcl(acl,{userSid,code,kind}={}){
  if(!code)code=kind==='dir'?'UNSAFE_DIRECTORY':kind==='file'?'UNSAFE_RUNTIME_FILE':'UNSAFE_ACL'
  check(typeof userSid==='string'&&/^S-\d-\d+(?:-\d+)+$/.test(userSid),'INVALID_USER_SID')
  check(acl&&typeof acl==='object'&&!Array.isArray(acl),code)
  check(acl.reparse!==true,code)
  check(acl.protected===true,code)
  if(kind==='dir')check(acl.container===true,code)
  const allowedOwners=new Set([userSid,ADMINISTRATORS_SID])
  check(allowedOwners.has(acl.ownerSid),code)
  const allowedRules=new Set([userSid,SYSTEM_SID,ADMINISTRATORS_SID])
  check(Array.isArray(acl.rules),code)
  let userRule=false
  for(const rule of acl.rules){
    check(rule&&rule.inherited===false,code)
    check(rule.type==='Allow',code)
    check(allowedRules.has(rule.sid),code)
    check(Number.isInteger(rule.rights)&&(rule.rights&FULL_CONTROL_MASK)===FULL_CONTROL_MASK,code)
    if(rule.sid===userSid)userRule=true
  }
  check(userRule,code)
  return true
}

function harden(target,{adapter=defaultAdapter(),kind='file',code}={}){
  assertWindows(adapter)
  adapter.hardenAcl(target,{kind})
  verifyAcl(adapter.readAcl(target),{userSid:adapter.userSid(),code:code||(kind==='dir'?'UNSAFE_DIRECTORY':'UNSAFE_FILE'),kind})
  return true
}

function privateDir(dir,{create=true,adapter=defaultAdapter()}={}){
  assertWindows(adapter)
  const fs=adapter.fs,p=adapter.path
  check(typeof dir==='string'&&dir.length>0&&!dir.includes('\0'),'INVALID_PATH')
  check(p.isAbsolute(dir),'INVALID_PATH')
  let st=fs.lstatSync(dir,{throwIfNoEntry:false})
  if(!st){
    if(!create)fs.lstatSync(dir) // preserve native ENOENT for callers such as `status`
    const missing=[]
    let cursor=dir
    while(!fs.lstatSync(cursor,{throwIfNoEntry:false})){
      missing.unshift(cursor)
      const parent=p.dirname(cursor)
      if(parent===cursor)break
      cursor=parent
    }
    fs.mkdirSync(dir,{recursive:true,mode:0o700})
    for(const created of missing){
      // Newly created runtime directories are hardened explicitly. Existing
      // directories are only verified, never silently re-ACLed.
      harden(created,{adapter,kind:'dir',code:'UNSAFE_DIRECTORY'})
    }
    st=fs.lstatSync(dir)
  }
  check(st.isDirectory()&&!st.isSymbolicLink(),'UNSAFE_DIRECTORY')
  const resolved=stripExtended(fs.realpathSync.native(dir))
  verifyAcl(adapter.readAcl(resolved),{userSid:adapter.userSid(),code:'UNSAFE_DIRECTORY',kind:'dir'})
  return resolved
}

function regular(file,optional=false,{adapter=defaultAdapter(),code='UNSAFE_RUNTIME_FILE'}={}){
  assertWindows(adapter)
  const fs=adapter.fs,p=adapter.path
  check(typeof file==='string'&&file.length>0&&!file.includes('\0'),'INVALID_PATH')
  check(p.isAbsolute(file),'INVALID_PATH')
  const st=fs.lstatSync(file,{throwIfNoEntry:false})
  if(!st){
    if(optional)return false
    throw error(code)
  }
  check(st.isFile()&&!st.isSymbolicLink(),code)
  check(st.nlink===1,code)
  verifyAcl(adapter.readAcl(file),{userSid:adapter.userSid(),code,kind:'file'})
  return true
}

function hardenFile(file,{adapter=defaultAdapter(),code='UNSAFE_FILE'}={}){
  assertWindows(adapter)
  const fs=adapter.fs
  const st=fs.lstatSync(file,{throwIfNoEntry:false})
  check(st&&st.isFile()&&!st.isSymbolicLink(),code)
  adapter.hardenAcl(file,{kind:'file'})
  verifyAcl(adapter.readAcl(file),{userSid:adapter.userSid(),code,kind:'file'})
  return true
}

function writeJSON(file,data,{adapter=defaultAdapter(),code='UNSAFE_RUNTIME_FILE'}={}){
  assertWindows(adapter)
  const fs=adapter.fs,p=adapter.path
  check(typeof file==='string'&&p.isAbsolute(file),'INVALID_PATH')
  const body=JSON.stringify(data)
  check(typeof body==='string','INVALID_JSON')
  const tmp=p.join(p.dirname(file),'.new-'+randomUUID())
  let fd
  try{
    fd=fs.openSync(tmp,'wx',0o600)
    adapter.hardenAcl(tmp,{kind:'file'})
    verifyAcl(adapter.readAcl(tmp),{userSid:adapter.userSid(),code,kind:'file'})
    try{
      fs.writeFileSync(fd,body)
      fs.fsyncSync(fd)
    }finally{
      fs.closeSync(fd);fd=null
    }
    // Windows has no portable directory fsync; file fsync + atomic replace is
    // the same pattern already used by core/src/store.js on win32.
    fs.renameSync(tmp,file)
  }finally{
    if(fd!==null&&fd!==undefined)try{fs.closeSync(fd)}catch{}
    try{fs.rmSync(tmp,{force:true})}catch{}
  }
  return true
}

function readJSON(file,fallback,{adapter=defaultAdapter(),code='UNSAFE_RUNTIME_FILE',maxBytes=8*1024*1024}={}){
  if(!regular(file,true,{adapter,code}))return fallback
  const fs=adapter.fs
  const st=fs.lstatSync(file)
  if(st.size>maxBytes)throw error('CORRUPT_RUNTIME_FILE')
  let text
  try{text=fs.readFileSync(file,'utf8')}
  catch{throw error('CORRUPT_RUNTIME_FILE')}
  try{return JSON.parse(text)}
  catch{throw error('CORRUPT_RUNTIME_FILE')}
}

module.exports={
  SYSTEM_SID,ADMINISTRATORS_SID,FULL_CONTROL_MASK,stripExtended,
  verifyAcl,harden,hardenedAclCheck:harden,privateDir,regular,hardenFile,writeJSON,readJSON,
  paths
}
