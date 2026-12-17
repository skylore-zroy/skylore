'use strict'
const fs=require('node:fs'),path=require('node:path'),local=require('./local')
const {need,str}=require('../v2/common')

function fields(value,allowed){
  need(value&&typeof value==='object'&&!Array.isArray(value)&&
    Object.keys(value).every(k=>allowed.includes(k)),'INVALID_INPUT')
}
function privateDir(dir,create=false){
  need(typeof dir==='string'&&path.isAbsolute(dir),'INVALID_INPUT')
  return local.privateDir(dir,create)
}
function checkedFile(file,privateOnly=true){
  const st=fs.lstatSync(file,{throwIfNoEntry:false})
  if(!st)return
  need(st.isFile()&&st.uid===process.getuid()&&st.nlink===1&&(!privateOnly||(st.mode&0o077)===0),'UNSAFE_FILE')
  return st
}
function syncDir(dir){
  const fd=fs.openSync(dir,'r')
  try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
}
const {writeJSON,readJSON}=local
// Templates and isolated exports must never be used to transport credentials.
const secret=/(?:\bsk-[A-Za-z0-9_-]{8,}|\bBearer\s+\S+|-----BEGIN [\w ]*PRIVATE KEY-----|(?:\b(?:api[ _-]?key|password|access[ _-]?token|authorization|secret|token|credential)|密码|密钥|令牌)["'\s]*[:=：]\s*\S|https?:\/\/[^/\s]+:[^/\s]+@|https:\/\/login\.tailscale\.com\/a\/)/iu
function publicText(value,max,empty=false){
  if(empty&&value==='')return ''
  const text=str(value,max).trim()
  need(!secret.test(text),'SENSITIVE_DATA')
  return text
}
module.exports={fields,privateDir,checkedFile,syncDir,writeJSON,readJSON,publicText,secret}
