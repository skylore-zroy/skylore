'use strict'
const fs=require('node:fs'),path=require('node:path')
const {randomUUID}=require('node:crypto')
const platform=require('..')
const {check,error}=require('./errors')

// On Darwin mode 0600 is set atomically by open. ACL-based backends
// protect the newly created file before any private bytes are written.
function createPrivate(file){
  const fd=fs.openSync(file,'wx',0o600)
  try{
    platform.protectFile(file,fd)
    return fd
  }catch(e){
    fs.closeSync(fd)
    fs.rmSync(file,{force:true})
    throw e
  }
}
function persist(file,bytes){
  const tmp=path.join(path.dirname(file),'.new-'+randomUUID())
  const fd=createPrivate(tmp)
  try{
    try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
    fs.renameSync(tmp,file)
    platform.syncDir(path.dirname(file))
  }finally{fs.rmSync(tmp,{force:true})}
}
function writeJSON(file,data){persist(file,JSON.stringify(data))}
function readJSON(file,fallback){
  // A concurrent rename may roll the record between lstat and open. Never
  // read from a different inode without first checking its ownership.
  for(let attempt=0;attempt<3;attempt++){
    let st
    try{st=platform.checkedFile(file)}
    catch(e){if(e.code==='UNSAFE_FILE')throw error('UNSAFE_RUNTIME_FILE');throw e}
    if(!st)return fallback
    let fd
    try{
      fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
      const opened=fs.fstatSync(fd)
      if(opened.dev!==st.dev||opened.ino!==st.ino)continue
      check(opened.isFile()&&opened.nlink===1&&opened.uid===st.uid&&opened.mode===st.mode,'UNSAFE_RUNTIME_FILE')
      try{return JSON.parse(fs.readFileSync(fd,'utf8'))}
      catch{throw error('CORRUPT_RUNTIME_FILE')}
    }catch(e){
      if(e.code==='ENOENT')continue
      if(e.code==='ELOOP')throw error('UNSAFE_RUNTIME_FILE')
      throw e
    }finally{if(fd!=null)fs.closeSync(fd)}
  }
  throw error('UNSAFE_RUNTIME_FILE')
}
module.exports={createPrivate,persist,writeJSON,readJSON}
