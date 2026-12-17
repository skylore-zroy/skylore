'use strict'
const fs=require('node:fs'), path=require('node:path')
const {randomUUID,createHash}=require('node:crypto')
const {fresh,restoreSeats,assert}=require('./core')
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const journal=require('./journal')
const fence='skylore v2 exclusive store\n'
const pause=new Int32Array(new SharedArrayBuffer(4))
const {createPrivate,persist}=require('./platform/common/files')
const {privateDir,ownedDirectory,checkedFile}=require('./platform')
const {readChecked}=require('./l0/state-files')
// Older stores can be user-readable. Do not change their modes on inspection.
const readStoreFile=(file,st=checkedFile(file,false))=>readChecked(file,st)
function optionalStoreFile(file){
  const st=checkedFile(file,false)
  return st?readStoreFile(file,st):null
}
function check(db,v){
  assert(db.version===v&&Array.isArray(db.projects)&&Array.isArray(db.connections),'不支持的记录格式')
  for(const p of db.projects)assert(typeof p.id==='string'&&[p.rooms,p.members,p.tasks].every(Array.isArray),'项目格式不完整')
  return db
}
class Store{
  constructor(dir,{lazy=false}={}){
    this.dir=dir
    this.refreshMirror=lazy
    const prior=fs.lstatSync(dir,{throwIfNoEntry:false})
    if(prior)assert(ownedDirectory(dir,prior),'工作台目录无效')
    else privateDir(path.resolve(dir),true)
    this.file=path.join(dir,'team-v2.json')
    this.journal=this.file+'.journal'
    this.old=path.join(dir,'team-v1.json')
    this.guard=this.old+'.lock'
    if(!lazy)this.locked(()=>this.upgrade())
  }
  locked(fn){
    const lock=this.file+'.lock'
    let fd
    for(let i=0;i<60;i++){
      try{fd=createPrivate(lock);break}
      catch(e){if(e.code!=='EEXIST')throw e;Atomics.wait(pause,0,0,5)}
    }
    assert(fd!==undefined,'工作台写锁占用，请确认旧宿主已退出并检查 '+lock)
    this.writing=true
    this.checkLock=()=>{
      const opened=fs.fstatSync(fd,{bigint:true})
      const live=fs.lstatSync(lock,{bigint:true,throwIfNoEntry:false})
      assert(live?.isFile()&&live.nlink===1n&&live.dev===opened.dev&&live.ino===opened.ino,'工作台写锁已变化')
    }
    try{fs.writeFileSync(fd,String(process.pid));return fn()}
    finally{
      try{this.checkLock();fs.unlinkSync(lock)}
      finally{this.writing=false;delete this.checkLock;fs.closeSync(fd)}
    }
  }
  upgrade(){
    // A dangling link must not be mistaken for an unused checkpoint name.
    if(checkedFile(this.file,false)){this.load();return}
    assert(!checkedFile(this.journal,false),'缺少事务检查点，禁止从旧版重建')
    const old=()=>optionalStoreFile(this.old)
    const before=old()
    const db=check(before?JSON.parse(before):fresh(),1)
    const guard=optionalStoreFile(this.guard)
    if(guard)assert(guard.toString()===fence,'原版正在写入，暂不升级')
    else {
      const fd=createPrivate(this.guard)
      try{fs.writeFileSync(fd,fence)}finally{fs.closeSync(fd)}
    }
    const live=old()
    assert((live===null&&before===null)||(live&&before&&live.equals(before)),'原库已变化，请重新打开')
    if(before){
      const copy=this.old+'.'+hash(before)+'.bak'
      if(!checkedFile(copy,false))persist(copy,before)
      assert(readStoreFile(copy).equals(before),'旧库备份校验失败')
    }
    Object.assign(db,{version:2,origin:before?hash(before):null,revision:0,boards:[],legacyLeases:[]})
    this.checkLock()
    persist(this.file,JSON.stringify(db))
  }
  stamp(){
    return [this.file,this.journal,...(fs.existsSync(this.file)?[]:[this.old])].map(file=>{
      const st=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false})
      return st?[st.ino,st.size,st.mtimeNs,st.ctimeNs].join('/'):'-'
    }).join('|')
  }
  static inspect(dir){
    const file=path.join(dir,'team-v2.json'),old=path.join(dir,'team-v1.json')
    if(checkedFile(file,false))return Store.read(dir)
    assert(!checkedFile(file+'.journal',false)&&!checkedFile(file+'.lock',false),'新版记录不完整或正在写入')
    const raw=optionalStoreFile(old)
    const db=check(raw?JSON.parse(raw):fresh(),1)
    for(const p of db.projects)restoreSeats(p)
    assert(!fs.existsSync(file)&&(!raw||raw.equals(readStoreFile(old))),'旧库正在变化，请刷新')
    return Object.assign(db,{origin:raw?hash(raw):null,version:2,revision:0,boards:[],legacyLeases:[]})
  }
  authority(){
    const st=fs.statSync(this.dir)
    return hash(JSON.stringify([fs.realpathSync(this.dir),st.dev,st.ino]))
  }
  static read(dir){
    // Isolated inspectors may read a consistent snapshot without creating files or upgrading.
    const file=path.join(dir,'team-v2.json')
    return Object.assign(Object.create(Store.prototype),{dir,file,journal:file+'.journal',guard:path.join(dir,'team-v1.json.lock')}).load()
  }
  state(){
    assert(readStoreFile(this.guard).toString()===fence,'旧版写保护失效，已暂停')
    for(let retry=0;retry<3;retry++){
      // Do not expose a command to another window between write and fsync.
      if(!this.writing&&fs.existsSync(this.file+'.lock')){
        for(let n=0;n<60&&fs.existsSync(this.file+'.lock');n++)Atomics.wait(pause,0,0,5)
        assert(!fs.existsSync(this.file+'.lock'),'事务仍在写入')
      }
      const stamp=this.stamp()
      if(stamp===this.cache?.stamp)return this.cache
      const raw=JSON.parse(readStoreFile(this.file))
      const epoch=[3,4].includes(raw.version)?raw.epoch:null
      const db=check(epoch?raw.checkpoint:raw,2)
      if(epoch)assert(checkedFile(this.journal,false),'事务日志缺失')
      const end=epoch?journal.read(this.journal,epoch,db):0
      if(raw.version===4||db.boards.some(b=>b.tasks.some(t=>t.adoption)||b.issues?.length))assert(db.authority,'缺少执行权存储依据')
      if(db.authority)assert(raw.version===4&&db.authority===this.authority(),'执行权存储不匹配，禁止副本派发')
      if(stamp!==this.stamp()||!this.writing&&fs.existsSync(this.file+'.lock'))continue
      for(const p of db.projects)restoreSeats(p)
      return this.cache={stamp,db,end,epoch}
    }
    throw Error('读取时发生并发写入，请重试')
  }
  load(){return !fs.existsSync(this.file)?Store.inspect(this.dir):journal.copy(this.state().db)}
  commit(base,db,changes){
    this.checkLock()
    const epoch=base.epoch||randomUUID()
    assert(base.stamp===this.stamp(),'写入基线已变化')
    db.revision=base.db.revision+1
    // First write upgrades the envelope. Older builds reject version 3.
    // Checkpoint before resetting the journal so either crash order replays.
    if(!base.epoch||base.end>=4*1024*1024||db.authority!==base.db.authority){
      const bytes=JSON.stringify({version:db.authority?4:3,epoch,checkpoint:db})
      if(!base.epoch)persist(this.journal,epoch+'\n')
      persist(this.file,bytes)
      if(base.epoch)persist(this.journal,epoch+'\n')
      this.cache={stamp:this.stamp(),epoch,end:epoch.length+1,db:JSON.parse(bytes).checkpoint}
      return
    }
    assert(checkedFile(this.journal,false),'事务日志缺失')
    const frame=journal.append(this.journal,base.end,db.revision,changes)
    this.cache=null
    journal.apply(base.db,db.revision,frame.changes)
    this.cache={stamp:this.stamp(),db:base.db,end:frame.end,epoch}
  }
  rollback(){
    // Only an untouched import is equivalent to v1. Preserve later writes.
    this.locked(()=>{
      const db=this.load()
      assert(db.revision===0,'已有新版写入，禁止有损回退')
      assert(db.origin===null?!checkedFile(this.old,false):hash(readStoreFile(this.old))===db.origin,'旧库指纹变化')
      this.checkLock()
      fs.renameSync(this.file,this.file+'.'+randomUUID()+'.archive')
      fs.unlinkSync(this.guard)
    })
  }
  rebuild(){if(fs.existsSync(this.file))this.change(()=>{},true)}
  change(fn,mirrorOnly=false){
    return this.locked(()=>{
      if(!fs.existsSync(this.file))this.upgrade()
      const base=this.state(),db=journal.copy(base.db),memory=require('./memory')
      const previous=mirrorOnly||this.refreshMirror||this.memoryError?null:memory.revisions(db)
      const answer=fn(db)
      assert(!answer?.then,'写事务不可跨异步操作')
      if(!mirrorOnly){
        if(db.boards.some(b=>b.tasks.some(t=>t.adoption)||b.issues?.length)){
          db.authority??=this.authority()
          assert(db.authority===this.authority(),'执行权存储不匹配')
        }
        db.boards=db.boards.filter(b=>db.projects.some(p=>p.id===b.projectId))
        // Record revisions in the same checksummed transaction. Opening a
        // historical store, replay and identical commands remain read-only.
        for(const b of db.boards){
          const p=db.projects.find(x=>x.id===b.projectId)
          const prev=base.db.boards.find(x=>x.projectId===b.projectId)
          const old=base.db.projects.find(x=>x.id===b.projectId)
          if(prev?.rev!==b.rev||!require('node:util').isDeepStrictEqual(old?.members,p.members))
            require('./v2/records').capture(b,p)
        }
        const changes=journal.diff(base.db,db)
        if(changes.length)this.commit(base,db,changes)
      }
      try{
        if(!previous||!require('node:util').isDeepStrictEqual(memory.revisions(db),previous))memory.mirror(this.dir,db,previous)
        this.refreshMirror=false
        this.memoryError=false
      }
      catch{this.memoryError=true}
      return answer
    })
  }
}
module.exports={Store}
