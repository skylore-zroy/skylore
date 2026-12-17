'use strict'
// Inspect the identity prefix and the new suffix of the exact resumed thread.
// No listing, history search, retries, persisted paths, messages or raw IDs.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {createHash}=require('node:crypto')
const cliVersion='0.178.0-alpha.5'
const source='codex.rollout.turn_context'
const hash=data=>createHash('sha256').update(data).digest('hex')
const full='dangerFullAccess'
const profileOK=p=>p==null||p.id===':danger-full-access'&&p.extends==null
function disagrees(o){
  if(!o)return false
  return ['sandboxPolicy','sandbox'].some(k=>Object.hasOwn(o,k)&&o[k]?.type!==full)||
    Object.hasOwn(o,'approvalPolicy')&&o.approvalPolicy!=='never'||!profileOK(o.activePermissionProfile)
}
function extract(bytes,threadId,turnId,cwd){
  if(!bytes.length||bytes.at(-1)!==10)return
  let start,context,complete
  const decoder=new TextDecoder('utf-8',{fatal:true})
  for(let pos=0;pos<bytes.length;){
    const next=bytes.indexOf(10,pos)
    const raw=bytes.subarray(pos,next)
    pos=next+1
    const text=decoder.decode(raw)
    const line=JSON.parse(text),p=line.payload
    if(!p||typeof line.type!=='string'||line.type==='session_meta')return
    if(line.type!=='turn_context'&&line.type!=='event_msg')continue
    if(p.thread_id!=null&&p.thread_id!==threadId||p.turn_id!=null&&p.turn_id!==turnId)return
    if(line.type==='event_msg'){
      if(['task_started','turn_started'].includes(p.type)){
        if(start||p.turn_id!==turnId)return
        start=hash(raw)
      }else if(['task_complete','turn_complete'].includes(p.type)){
        if(!context||complete||p.turn_id!==turnId||p.error)return
        complete=true
      }else if(['turn_aborted','thread_rolled_back'].includes(p.type))return
      else if(p.type==='thread_settings_applied'){
        const v=p.thread_settings
        if(v?.approval_policy!=='never'||v.permission_profile?.type!=='disabled')return
      }
      continue
    }
    // Compaction can write more than one context. Never pick a winner.
    // A malformed writer cannot supply the same policy twice and rely on last-key-wins parsing.
    for(const k of ['turn_id','approval_policy','permission_profile','cwd']){
      if(text.split('"'+k+'"').length!==2)return
    }
    if(!start||context||complete||p.turn_id!==turnId||p.cwd!==cwd||
       p.permission_profile?.type!=='disabled'||Object.keys(p.permission_profile).length!==1||
       !profileOK(p.active_permission_profile)||p.approval_policy!=='never'||
       'sandbox_policy' in p||'file_system_sandbox_policy' in p||disagrees(p))return
    context=hash(raw)
  }
  if(context)return {threadId,turnId,source,cliVersion,startHash:start,contextHash:context,profile:'disabled',approval:'never'}
}
function begin({exe,thread,home,link}){
  const threadId=thread?.id,file=thread?.path
  if(!link||threadId!==link.id||!threadId||thread.ephemeral||!file||!path.isAbsolute(file))return
  const pkg=JSON.parse(fs.readFileSync(path.join(path.dirname(exe),'codex-package.json'),'utf8'))
  if(pkg.variant!=='codex'||pkg.version!==cliVersion)return
  const root=fs.realpathSync(home||process.env.CODEX_HOME||path.join(os.homedir(),'.codex'))
  const sessions=path.join(root,'sessions')
  const rel=path.relative(sessions,file).split(path.sep)
  if(rel.length!==4||!/^\d{4}\/\d{2}\/\d{2}$/.test(rel.slice(0,3).join('/'))||
    !/^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-/.test(rel[3])||
    !rel[3].endsWith('-'+threadId+'.jsonl')||fs.realpathSync(file)!==file)return
  const info=fs.lstatSync(file)
  if(!info.isFile()||info.nlink!==1||!info.size||process.getuid&&(info.uid!==process.getuid()||info.mode&0o022))return
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
  const same=st=>st.isFile()&&st.ino===info.ino&&st.dev===info.dev&&st.nlink===1&&st.mode===info.mode&&st.uid===info.uid
  const read=(at,n)=>{
    const buf=Buffer.alloc(n)
    if(fs.readSync(fd,buf,0,n,at)!==n)throw Error('short read')
    return buf
  }
  let closed=false,cutoff
  const close=()=>{if(!closed){closed=true;try{fs.closeSync(fd)}catch{}}}
  try{
    const initial=fs.fstatSync(fd)
    if(!same(initial)||initial.size!==info.size||read(info.size-1,1)[0]!==10){close();return}
    // Session trees may share session_id. Match the thread's own id, not its parent or root.
    const prefix=()=>read(0,Math.min(info.size,512)).toString('utf8').split('\n',1)[0]
    const header=prefix()
    const ownId=header.match(/^\{\s*"timestamp":\s*"[^"]+",\s*(?:"ordinal":\s*\d+,\s*)?"type":\s*"session_meta",\s*"payload":\s*\{\s*(?:"(?:session_id|account_scoped|creator_user_id|creator_account_id)":\s*(?:"[^"]+"|true|false|null),\s*)*"id":\s*"([^"]+)"/)
    if(!ownId||ownId[1]!==threadId){close();return}
    return {close,cutoff(){
      if(closed||cutoff){close();return}
      try{cutoff=fs.fstatSync(fd)}catch{close()}
    },finish(turnId){
      if(closed)return
      try{
        const st=fs.fstatSync(fd),n=st.size-info.size
        if(!cutoff||cutoff.size!==st.size||cutoff.ctimeMs!==st.ctimeMs||!same(st)||n<=0||n>16*1024*1024||!same(fs.lstatSync(file))||fs.realpathSync(file)!==file)return
        if(prefix()!==header||read(info.size-1,1)[0]!==10)return
        const bytes=read(info.size,n)
        const end=fs.fstatSync(fd)
        if(!same(end)||end.size!==st.size||end.ctimeMs!==st.ctimeMs||!same(fs.lstatSync(file)))return
        return extract(bytes,threadId,turnId,thread.cwd)
      }catch{return}finally{close()}
    }}
  }catch{close()}
}
// Use the writer's versioned format only for an existing binding. A missing
// context or a failed observation must not change transport or access policy.
function observe(options){
  let window
  try{window=begin(options)}catch{}
  const id=options.thread?.id
  let started,completed,bad=disagrees(options.response),closed=false
  return {
    conflict(){bad=true},
    cutoff(){window?.cutoff()},
    watch(method,p,turnId){
      if(closed||p.threadId!==id)return
      if(method==='thread/settings/updated'){
        if(disagrees(p.threadSettings))bad=true
      }else if(method==='turn/started'){
        if(started||p.turn?.id!==turnId||p.turnId!=null&&p.turnId!==turnId||disagrees(p.turn))bad=true
        started=turnId
      }else if(method==='turn/completed'){
        if(completed||started!==turnId||p.turn?.id!==turnId||p.turn?.status!=='completed'||p.turnId!=null&&p.turnId!==turnId||disagrees(p.turn))bad=true
        completed=turnId
      }else if(method.startsWith('item/')&&p.turnId===turnId&&!started)bad=true
    },
    finish(turnId){
      if(closed)return
      closed=true
      if(bad||!turnId||started!==turnId||completed!==turnId){window?.close();return}
      return window?.finish(turnId)
    },
    close(){closed=true;window?.close()}
  }
}
module.exports={observe,disagrees,source,cliVersion}
