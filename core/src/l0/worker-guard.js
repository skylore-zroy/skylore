'use strict'
// Acquire process-wide ownership before loading the project or its Store.
// The descriptor remains in this process (not the controller) through drain.
const path=require('node:path')
const fs=require('node:fs')
const {privateDir,exclusively,codeOf,check,readJSON,writeJSON}=require('./local')
try {
  const location=path.join(process.argv[2],'.skylore')
  const existing=process.argv[3]==='existing'
  if(existing)check(fs.lstatSync(location,{throwIfNoEntry:false}),'STORE_MISSING')
  const dir=privateDir(location,!existing)
  const st=fs.statSync(dir),identity=st.dev+'/'+st.ino
  check(!process.argv[4]||process.argv[4]===identity,'PROJECT_CHANGED')
  if(existing)check(fs.lstatSync(path.join(dir,'team-v2.json'),{throwIfNoEntry:false}),'STORE_MISSING')
  const release=exclusively(path.join(dir,'worker.lock'))
  process.on('exit',release)
  const priorFile=path.join(dir,'worker-owner.json'),lock=path.join(dir,'team-v2.json.lock')
  const prior=readJSON(priorFile,null)
  const residue=fs.lstatSync(lock,{throwIfNoEntry:false})
  if(residue){
    check(residue.isFile()&&residue.nlink===1&&residue.uid===process.getuid()&&
      (residue.mode&0o077)===0&&prior?.identity===identity&&Number.isSafeInteger(prior.pid)&&
      prior.pid>1&&fs.readFileSync(lock,'utf8')===String(prior.pid),'LOCK_UNCONFIRMED')
    let gone=false
    try{process.kill(prior.pid,0)}catch(e){gone=e.code==='ESRCH'}
    check(gone,'LOCK_UNCONFIRMED')
    fs.renameSync(lock,lock+'.orphan-'+require('node:crypto').randomUUID())
  }
  writeJSON(priorFile,{pid:process.pid,identity})
  require('./worker')
} catch(e) {
  process.send({type:'fatal',error:e.code==='LOCKED'?'PROJECT_BUSY':codeOf(e)},()=>process.exit(1))
}
