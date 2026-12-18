'use strict'
// Recovery for a completed single-turn DSH v4 job whose handoff was
// rejected by the old dispatcher. Never accept caller-supplied
// answer text or read an arbitrary path. Only the final public text is used.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),zlib=require('node:zlib')
const {digest,get,one,need}=require('../v2/common')
const {secret,checkedFile}=require('./state-files')
const {inputs,decode}=require('../v2/adapter')
const {pack}=require('../v2/context')
const valid=x=>need(x,'RECONCILE_REQUIRED')
function transcript(session){
  valid(typeof session==='string'&&/^session-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(session))
  const root=path.join(os.homedir(),'.dsh','sessions')
  const matches=fs.readdirSync(root,{withFileTypes:true}).filter(d=>d.isDirectory())
    .map(d=>path.join(root,d.name,session,'session.v4.jsonl.zstd')).filter(f=>fs.existsSync(f))
  valid(matches.length===1)
  const file=matches[0]
  valid(fs.realpathSync.native(file)===file)
  const stat=checkedFile(file)
  valid(stat&&stat.size>0&&stat.size<=16*1024*1024)
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW)
  try{
    const live=fs.fstatSync(fd)
    valid(live.ino===stat.ino&&live.dev===stat.dev&&live.size===stat.size)
    const raw=fs.readFileSync(fd)
    const text=zlib.zstdDecompressSync(raw,{maxOutputLength:64*1024*1024}).toString('utf8')
    return text.trim().split('\n').map(line=>JSON.parse(line))
  }finally{fs.closeSync(fd)}
}
function receipt(ctx,stepId,attemptId,session,evidence,rows){
  const {p,b}=ctx,s=one(b.steps,'stepId',stepId),a=one(b.attempts,'attemptId',attemptId)
  const t=one(b.tasks,'taskId',s.taskId),m=get(p,s.ownerId)
  valid(t.l2&&s.kind==='work'&&s.mode==='work'&&s.state==='reconciling'&&s.activeAttemptId===attemptId&&
    a.taskId===t.taskId&&a.stepId===stepId&&a.memberId===m.id&&a.providerId==='dsh'&&m.provider===a.providerId&&
    a.status==='unknown'&&['INVALID_INPUT','INVALID_CONTROL'].includes(a.reason)&&a.planRev===t.planRev&&a.bindingRev===s.bindingRev&&
    !a.resultRef&&!a.pendingIssue&&!a.incompleteResponse&&!a.reconciliation&&!s.pauseAfterCheck&&!t.paused)
  const header=rows[0],end=rows.at(-1)
  valid(header?.type==='session'&&header.version===4&&header.id===session&&header.cwd===p.root&&
    header.createdAt>=Date.parse(a.dispatchAt)&&end?.time<=Date.parse(a.unknownAt)&&header.createdAt<=end.time&&
    end.type==='turn/end'&&end.data.reason?.kind==='completed'&&end.data.turn===1&&
    rows.filter(r=>r.type==='turn/start').length===1&&rows.filter(r=>r.type==='turn/end').length===1)
  const users=rows.filter(r=>r.type==='user/message'&&r.data.source?.kind!=='runtime-context')
  valid(users.length===1&&users[0].data.source?.kind==='user'&&users[0].data.content?.length===1)
  const seat=require('../v2/instances').physical(m,s)
  valid(!a.sessionId||a.sessionId===seat.currentSessionId)
  // Reconstruct the same role memory as the original scheduler. Older
  // dispatches sometimes used no notes. Either path must match both hashes
  // and the exact single prompt recorded by the client.
  const notes=require('./state-sessions').notes(p,b,seat,t.taskId)
  let {materials}=pack(p,b,t,s,null,true,notes,a.access)
  const matches=()=>digest([materials,a.inputRefs,s.dependsOn,s.bindingRev])===a.inputHash
  if(!matches())materials=pack(p,b,t,s,null,true,[],a.access).materials
  valid(matches())
  const mails=a.inputRefs.map(id=>one(b.messages,'messageId',id))
  const prompt=inputs({p,b,t,s,a,m:seat,materials,mails}).map(row=>row.role+'\n'+row.content).join('\n\n')
  valid(a.inputRefs.includes(s.assignmentId)&&users[0].data.content[0].text===prompt)
  const last=rows.at(-3),done=rows.at(-2)
  valid(last?.type==='assistant/message'&&last.data.message?.role==='assistant'&&done?.type==='step/end'&&
    done.data.turn===1&&last.data.turn===1&&last.data.step===done.data.step&&last.time<=end.time)
  const body=last.data.message.content.filter(part=>part.type==='text')
  valid(body.length===1&&typeof body[0].text==='string'&&!secret.test(body[0].text))
  const response=body[0].text.trim(),result=decode(response,'work')
  valid(Object.keys(result.meta).every(k=>['mail','checkpoint'].includes(k))&&
    typeof result.meta.mail?.text==='string'&&result.meta.mail.text.length<=require('../l2/mail').TEXT)
  if(a.reason==='INVALID_CONTROL')valid(result.repaired==='windows_mail_path'&&result.text.trim())
  else valid(!result.repaired&&result.meta.mail.text.length>400)
  result.outputUnits=response.length
  return {attemptId,outcome:'succeeded',terminated:true,effects:'cleared',result,
    evidence:evidence+'\nDSH v4 · '+digest([session,header.createdAt,end.time,prompt,response])+
      (result.repaired?' · '+result.repaired:'')}
}
function recover(ctx,stepId,attemptId,session,evidence){
  return receipt(ctx,stepId,attemptId,session,evidence,transcript(session))
}
module.exports={recover,receipt}
