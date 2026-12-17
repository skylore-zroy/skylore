'use strict'
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {check,error}=require('../common/errors')
const uid=process.getuid()
const defaultHome=()=>path.resolve(process.env.SKYLORE_HOME||path.join(os.homedir(),'.skylore','l2-development'))
const ownedDirectory=(_dir,st)=>st.isDirectory()&&st.uid===uid
function privateDir(dir,create=true){
  if(create)fs.mkdirSync(dir,{recursive:true,mode:0o700})
  const st=fs.lstatSync(dir)
  check(ownedDirectory(dir,st)&&!(st.mode&0o077),'UNSAFE_DIRECTORY')
  return fs.realpathSync.native(dir)
}
function safeFile(st,privateOnly){
  return st.isFile()&&st.uid===uid&&st.nlink===1&&(!privateOnly||!(st.mode&0o077))
}
function checkedFile(file,privateOnly=true){
  const st=fs.lstatSync(file,{throwIfNoEntry:false})
  if(!st)return
  check(safeFile(st,privateOnly),'UNSAFE_FILE')
  return st
}
function protectFile(_file,fd){
  check(safeFile(fs.fstatSync(fd),true),'UNSAFE_FILE')
}
function syncDir(dir){
  const fd=fs.openSync(dir,'r')
  try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
}
// Darwin O_EXLOCK is atomic with open. Never unlink a lifetime lock or
// evict an owner based on elapsed time. The kernel releases it on death.
function exclusively(file){
  const prior=fs.lstatSync(file,{throwIfNoEntry:false})
  check(!prior||safeFile(prior,true),'UNSAFE_RUNTIME_FILE')
  const {O_RDWR,O_CREAT,O_NONBLOCK,O_NOFOLLOW}=fs.constants
  const O_EXLOCK=0x20
  let fd
  try{
    fd=fs.openSync(file,O_RDWR|O_CREAT|O_NONBLOCK|O_NOFOLLOW|O_EXLOCK,0o600)
    const st=fs.fstatSync(fd)
    check(safeFile(st,true)&&(!prior||prior.dev===st.dev&&prior.ino===st.ino),'UNSAFE_LOCK')
    return ()=>{if(fd!=null){fs.closeSync(fd);fd=null}}
  }catch(e){
    if(fd!=null)fs.closeSync(fd)
    if(e.code==='EAGAIN'||e.code==='EWOULDBLOCK')throw error('LOCKED')
    throw e
  }
}
module.exports={defaultHome,ownedDirectory,privateDir,checkedFile,protectFile,syncDir,exclusively}
