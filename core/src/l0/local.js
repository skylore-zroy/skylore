'use strict'
// macOS only. Exclusive opens are atomic and released by the kernel on death.
// Never unlink a lock inode or use a time limit to evict a live owner.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {randomUUID}=require('node:crypto')
const uid=process.getuid()
const error=(code)=>Object.assign(new Error(code),{code})
const check=(condition,code)=>{if(!condition)throw error(code)}
const codeOf=e=>/^[A-Z][A-Z0-9_]{1,80}$/.test(e?.code||'')?e.code:'LOCAL_FAILURE'
const maxFrame=1024*1024
const defaultHome=()=>path.resolve(process.env.SKYLORE_HOME||path.join(os.homedir(),'.skylore','l2-development'))
function privateDir(dir,create=true) {
  if(create) fs.mkdirSync(dir,{recursive:true,mode:0o700})
  const st=fs.lstatSync(dir)
  check(st.isDirectory() && st.uid===uid && !(st.mode&0o077),'UNSAFE_DIRECTORY')
  return fs.realpathSync.native(dir)
}
function regular(file,optional=false) {
  const st=fs.lstatSync(file,{throwIfNoEntry:false})
  if(!st&&optional) return false
  check(st?.isFile() && st.uid===uid && !(st.mode&0o077) && st.nlink===1,'UNSAFE_RUNTIME_FILE')
  return true
}
function exclusively(file) {
  check(process.platform==='darwin','MACOS_REQUIRED')
  regular(file,true)
  const {O_RDWR,O_CREAT,O_NONBLOCK,O_NOFOLLOW}=fs.constants
  let fd
  try {
    fd=fs.openSync(file,O_RDWR|O_CREAT|O_NONBLOCK|O_NOFOLLOW|0x20,0o600)
    const st=fs.fstatSync(fd)
    check(st.isFile() && st.uid===uid && st.nlink===1 && !(st.mode&0o077),'UNSAFE_LOCK')
    return ()=>{if(fd!=null){fs.closeSync(fd);fd=null}}
  } catch(e) {
    if(fd!=null)fs.closeSync(fd)
    if(e.code==='EAGAIN'||e.code==='EWOULDBLOCK')throw error('LOCKED')
    throw e
  }
}
function writeJSON(file,data) {
  const tmp=path.join(path.dirname(file),'.new-'+randomUUID())
  const fd=fs.openSync(tmp,'wx',0o600)
  try{
    try{ fs.writeFileSync(fd,JSON.stringify(data)); fs.fsyncSync(fd) }
    finally{ fs.closeSync(fd) }
    fs.renameSync(tmp,file)
    const dir=fs.openSync(path.dirname(file),'r')
    try{fs.fsyncSync(dir)}finally{fs.closeSync(dir)}
  }finally{ fs.rmSync(tmp,{force:true}) }
}
function readJSON(file,fallback){
  if(!regular(file,true))return fallback
  try{return JSON.parse(fs.readFileSync(file,'utf8'))}
  catch{throw error('CORRUPT_RUNTIME_FILE')}
}
function endpoint(home) {
  const info=readJSON(path.join(home,'runtime.json'))
  if(!info)throw error('OFFLINE')
  const dir=path.dirname(info.socket)
  check((dir===home||/^\/private\/tmp\/skylore-[A-Za-z0-9]{6}$/.test(dir))&&
    path.basename(info.socket)==='control.sock' && dir===privateDir(dir,false),'UNSAFE_ENDPOINT')
  const st=fs.lstatSync(info.socket)
  check(st.isSocket()&&st.uid===uid&&!(st.mode&0o077),'UNSAFE_SOCKET')
  return info
}
function encode(value) {
  const body=Buffer.from(JSON.stringify(value))
  check(body.length>0&&body.length<=maxFrame,'FRAME_SIZE')
  const header=Buffer.alloc(4)
  header.writeUInt32BE(body.length)
  return Buffer.concat([header,body])
}
// One request per authenticated connection. Validate size before allocating.
function receive(socket,handler) {
  const header=Buffer.alloc(4)
  let offset=0,body
  socket.on('data',function chunk(bytes){
    let i=0
    if(!body){
      i=bytes.copy(header,offset)
      offset+=i
      if(offset<4)return
      const n=header.readUInt32BE()
      if(!n||n>maxFrame){socket.destroy();return}
      body=Buffer.alloc(n)
      offset=0
    }
    if(bytes.length-i>body.length-offset){socket.destroy();return}
    offset+=bytes.copy(body,offset,i)
    if(offset===body.length){
      socket.off('data',chunk)
      try{handler(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body)))}
      catch{socket.destroy()}
    }
  })
}
module.exports={check,error,codeOf,defaultHome,privateDir,exclusively,writeJSON,readJSON,endpoint,encode,receive}
