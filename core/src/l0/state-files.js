'use strict'
const fs=require('node:fs'),path=require('node:path'),local=require('./local')
const {randomUUID}=require('node:crypto')
const {createPrivate}=require('../platform/common/files')
const {need,str}=require('../v2/common')

function fields(value,allowed){
  need(value&&typeof value==='object'&&!Array.isArray(value)&&
    Object.keys(value).every(k=>allowed.includes(k)),'INVALID_INPUT')
}
function privateDir(dir,create=false){
  need(typeof dir==='string'&&path.isAbsolute(dir),'INVALID_INPUT')
  return local.privateDir(dir,create)
}
const {checkedFile,syncDir,ownedDirectory}=require('../platform')
const {writeJSON,readJSON}=local
// Old human-readable projections may already exist. Check their owner
// without changing permissions. Only newly created directories are private.
function projectionDir(parent,name){
  const dir=path.resolve(parent,name),st=fs.lstatSync(dir,{throwIfNoEntry:false})
  if(st)need(ownedDirectory(dir,st),'UNSAFE_DIRECTORY')
  const real=st?fs.realpathSync.native(dir):privateDir(dir,true)
  need(real===dir,'UNSAFE_DIRECTORY')
  return real
}
function sameVersion(a,b){
  return a?.dev===b?.dev&&a?.ino===b?.ino&&a?.ctimeMs===b?.ctimeMs&&a?.size===b?.size
}
// Never read a replacement through the name we just checked, even on
// systems without O_NOFOLLOW. The descriptor must match the checked inode.
function readChecked(file,st,max=Infinity,code='UNSAFE_FILE'){
  need(st&&st.size<=max,code)
  const {O_RDONLY,O_NOFOLLOW,O_NONBLOCK}=fs.constants
  const fd=fs.openSync(file,O_RDONLY|O_NOFOLLOW|O_NONBLOCK)
  try{
    const opened=fs.fstatSync(fd)
    need(opened.isFile()&&opened.nlink===1&&sameVersion(st,opened),code)
    const bytes=fs.readFileSync(fd)
    need(bytes.length===opened.size&&sameVersion(opened,fs.fstatSync(fd)),code)
    return bytes
  }finally{fs.closeSync(fd)}
}
function publishProjection(file,text,prior,code='WORKSPACE_CHANGED'){
  const dir=path.dirname(file),tmp=path.join(dir,'.new-'+randomUUID())
  const fd=createPrivate(tmp)
  try{
    try{fs.writeFileSync(fd,text)}finally{fs.closeSync(fd)}
    need(sameVersion(checkedFile(file,false),prior)&&fs.realpathSync.native(dir)===dir,code)
    if(prior)fs.renameSync(tmp,file)
    else fs.linkSync(tmp,file)
  }finally{fs.rmSync(tmp,{force:true})}
}
// Templates and isolated exports must never be used to transport credentials.
const secret=/(?:\bsk-[A-Za-z0-9_-]{8,}|\bBearer\s+\S+|-----BEGIN [\w ]*PRIVATE KEY-----|(?:\b(?:api[ _-]?key|password|access[ _-]?token|authorization|secret|token|credential)|密码|密钥|令牌)["'\s]*[:=：]\s*\S|https?:\/\/[^/\s]+:[^/\s]+@|https:\/\/login\.tailscale\.com\/a\/)/iu
function publicText(value,max,empty=false){
  if(empty&&value==='')return ''
  const text=str(value,max).trim()
  need(!secret.test(text),'SENSITIVE_DATA')
  return text
}
module.exports={fields,privateDir,checkedFile,syncDir,writeJSON,readJSON,publicText,secret,
  projectionDir,readChecked,sameVersion,publishProjection}
