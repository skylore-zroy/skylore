'use strict'
// An import is a sealed, non-executable export. It never creates a Store,
// a project registration, an execution permit or a new owner for old work.
const fs=require('node:fs'),path=require('node:path')
const {createHash}=require('node:crypto')
const {Store}=require('../store')
const {digest,need,str,one,fail}=require('../v2/common')
const {privateDir,checkedFile,writeJSON,readJSON,syncDir,fields,secret}=require('./state-files')
const old='team-v1.json',file='team-v2.json',journal=file+'.journal',guard=old+'.lock'
const names=[old,guard,file,journal]
const unsafeKey=/^(?:api[_-]?key|secret|access[_-]?token|refresh[_-]?token|password|authorization|cookie|private[_-]?key|credentials?|token|__proto__)$/i
function checkContent(value){
  if(typeof value==='string')need(!secret.test(value),'SENSITIVE_DATA')
  else if(value&&typeof value==='object')for(const [key,item] of Object.entries(value)){
    need(!unsafeKey.test(key),'SENSITIVE_DATA')
    checkContent(item)
  }
}
function fingerprint(dir){
  const st=fs.lstatSync(dir)
  need(st.isDirectory()&&st.uid===process.getuid(),'UNSAFE_DIRECTORY')
  need(!checkedFile(path.join(dir,file+'.lock'),false),'BUSY')
  const hashes={}
  let partial=false
  for(const name of names){
    const location=path.join(dir,name),info=checkedFile(location,false)
    if(!info)continue
    const fd=fs.openSync(location,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW)
    try{
      const before=fs.fstatSync(fd)
      need(info.ino===before.ino&&info.dev===before.dev,'SOURCE_CHANGED')
      const bytes=fs.readFileSync(fd)
      if(name===guard)need(bytes.toString()==='skylore v2 exclusive store\n','BUSY')
      if(name===journal)partial=bytes.at(-1)!==10
      const after=fs.fstatSync(fd)
      need(after.ctimeMs===before.ctimeMs&&after.size===bytes.length,'SOURCE_CHANGED')
      hashes[name]=createHash('sha256').update(bytes).digest('hex')
    }finally{fs.closeSync(fd)}
  }
  need(hashes[file]||hashes[old],'NO_SOURCE')
  need(hashes[file]?hashes[guard]:!hashes[guard]&&!hashes[journal],'INCOMPLETE_SOURCE')
  return {sourceHash:digest([dir,st.dev,st.ino,hashes]),partial,modern:!!hashes[file],hasJournal:!!hashes[journal]}
}
function summarize(p,b){
  need(typeof p.name==='string'&&p.name.trim()&&p.id&&!secret.test(p.id),'INVALID_SOURCE')
  const tasks=p.tasks.length+(b?.tasks?.length||0)
  const messages=p.rooms.reduce((total,r)=>total+r.messages.length,0)+(b?.messages?.length||0)
  const pending=(b?.steps||[]).filter(s=>['starting','running','pausing','reconciling'].includes(s.state)).length
  return {projectId:p.id,name:secret.test(p.name)?'[敏感内容已隐藏]':p.name,members:p.members.length,tasks,messages,pending}
}
function inspect(source){
  need(typeof source==='string'&&path.isAbsolute(source),'INVALID_INPUT')
  need(fs.lstatSync(source,{throwIfNoEntry:false})?.isDirectory(),'NO_SOURCE')
  const dir=fs.realpathSync(source),first=fingerprint(dir)
  let db,version,projects
  try{
    const raw=JSON.parse(fs.readFileSync(path.join(dir,first.modern?file:old),'utf8'))
    version=raw.version
    need(first.modern?[2,3,4].includes(version):version===1,'UNSUPPORTED_VERSION')
    need((version>=3)===first.hasJournal,'INCOMPLETE_SOURCE')
    if(version>=3)need(typeof raw.epoch==='string'&&raw.epoch.trim(),'INVALID_SOURCE')
    db=Store.inspect(dir)
    need(Number.isSafeInteger(db.revision)&&db.revision>=0&&Array.isArray(db.boards),'INVALID_SOURCE')
    const ids=new Set(db.projects.map(p=>p.id))
    need(ids.size===db.projects.length&&db.boards.every(b=>ids.has(b.projectId))&&
      new Set(db.boards.map(b=>b.projectId)).size===db.boards.length,'SOURCE_CONFLICT')
    projects=db.projects.map(p=>summarize(p,db.boards.find(b=>b.projectId===p.id)))
  }catch(e){
    if(e.code&&/^[A-Z_]+$/.test(e.code))throw e
    fail(/执行权/.test(e.message)?'AUTHORITY_MISMATCH':'INVALID_SOURCE')
  }
  need(first.sourceHash===fingerprint(dir).sourceHash,'SOURCE_CHANGED')
  const warnings=['HANDOVER_REQUIRED']
  if(first.partial)warnings.push('INCOMPLETE_TAIL_IGNORED')
  if(db.legacyLeases?.length||projects.some(x=>x.pending))warnings.push('RECONCILE_REQUIRED')
  if(db.connections.length)warnings.push('CONNECTIONS_EXCLUDED')
  const report={sourceHash:first.sourceHash,version,revision:db.revision,projects,warnings,executable:false}
  return {report,dir,db}
}
function isolated(db,projectId){
  const project=one(db.projects,'id',projectId)
  const board=db.boards.find(b=>b.projectId===projectId)
  const rooms=new Set(project.rooms.map(r=>r.id))
  need(rooms.size===project.rooms.length&&new Set(project.members.map(m=>m.id)).size===project.members.length,'SOURCE_CONFLICT')
  for(const m of project.members)if(m.boundRoomId)
    need(project.rooms.some(r=>r.id===m.boundRoomId&&r.privateTo===m.id),'INVALID_BINDING')
  delete project.l0
  if(board){
    for(const key of ['access','grants','l0Worker','l0Commands','charges','samples','usage','selections','drafts'])
      delete board[key]
    for(const t of board.tasks){
      delete t.executor;delete t.l0Grant
    }
    for(const a of board.attempts){delete a.hostId;delete a.pid}
    for(const c of board.commands){
      delete c.workspace
      if(c.result){delete c.result.grantId;delete c.result.viewId}
    }
    for(const e of board.evidence)need(digest(e.body)===e.sha256,'EVIDENCE_CHANGED')
    for(const s of board.steps){
      need(board.tasks.some(t=>t.taskId===s.taskId),'SOURCE_CONFLICT')
      if(s.activeAttemptId)need(board.attempts.some(a=>a.attemptId===s.activeAttemptId&&
        a.taskId===s.taskId&&a.stepId===s.stepId),'SOURCE_CONFLICT')
      if(s.resultHash)need(board.evidence.some(e=>e.evidenceId===s.evidenceId&&e.taskId===s.taskId&&
        e.stepId===s.stepId&&e.sha256===s.resultHash),'EVIDENCE_CHANGED')
    }
  }
  const snapshot={format:'skylore.read-only.v1',executable:false,project,...(board?{board}:{})}
  checkContent(snapshot)
  return snapshot
}
function run({home,op,payload,commandId}){
  const {source,sourceHash,projectId}=payload
  if(op==='import.inspect'){
    fields(payload,['source'])
    return inspect(source).report
  }
  fields(payload,['source','sourceHash','projectId'])
  str(commandId,160);str(projectId,160);str(source,4096)
  need(typeof sourceHash==='string'&&/^[0-9a-f]{64}$/.test(sourceHash),'INVALID_INPUT')
  const stageId=digest(['stage',commandId]),requestHash=digest([op,payload])
  const parent=path.join(privateDir(home),'staging'),dest=path.join(parent,stageId)
  if(fs.lstatSync(parent,{throwIfNoEntry:false})){
    privateDir(parent)
    if(fs.lstatSync(dest,{throwIfNoEntry:false})){
      privateDir(dest)
      const receipt=readJSON(path.join(dest,'receipt.json'))
      need(receipt?.requestHash===requestHash,'ID_REUSE')
      need(digest(readJSON(path.join(dest,'snapshot.json'))||null)===receipt.result.snapshotHash,'EVIDENCE_CHANGED')
      return receipt.result
    }
  }
  const {dir,report,db}=inspect(source)
  need(report.sourceHash===sourceHash,'SOURCE_CHANGED')
  const target=path.join(fs.realpathSync(home),'staging')
  need(target!==dir&&!target.startsWith(dir+path.sep)&&!dir.startsWith(target+path.sep),'SOURCE_OVERLAP')
  const snapshot=isolated(db,projectId)
  const result={stageId,sourceHash,projectId,snapshotHash:digest(snapshot),version:report.version,
    revision:report.revision,warnings:report.warnings,executable:false}
  privateDir(parent,true)
  const tmp=fs.mkdtempSync(path.join(parent,'.pending-'))
  try{
    const copy=path.join(tmp,'snapshot.json'),receipt=path.join(tmp,'receipt.json')
    // Block even a different runtime home from treating this export as a project root.
    const fence=path.join(tmp,'.skylore')
    writeJSON(fence,{format:snapshot.format,executable:false})
    writeJSON(copy,snapshot)
    const check=readJSON(copy)
    need(digest(check)===result.snapshotHash&&
      digest(summarize(check.project,check.board))===digest(one(report.projects,'projectId',projectId)),'EVIDENCE_CHANGED')
    need(fingerprint(dir).sourceHash===sourceHash,'SOURCE_CHANGED')
    writeJSON(receipt,{requestHash,result})
    for(const f of [copy,receipt,fence])fs.chmodSync(f,0o400)
    syncDir(tmp)
    fs.renameSync(tmp,dest)
    syncDir(parent)
  }finally{fs.rmSync(tmp,{recursive:true,force:true})}
  return result
}
module.exports={run}
