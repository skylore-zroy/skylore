'use strict'
// Recover a completed Claude review rejected by the old scope validator.
// Inputs and the final public answer come solely from the original session.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {digest,get,one,need,binding}=require('../v2/common')
const {secret,checkedFile}=require('./state-files')
const {inputs,decode}=require('../v2/adapter')
const {pack}=require('../v2/context')
const valid=x=>need(x,'RECONCILE_REQUIRED')
const issued=new WeakMap()
function transcript(session){
  valid(typeof session==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(session))
  const root=path.join(os.homedir(),'.claude','projects')
  const matches=fs.readdirSync(root,{withFileTypes:true}).filter(d=>d.isDirectory())
    .map(d=>path.join(root,d.name,session+'.jsonl')).filter(f=>fs.existsSync(f))
  valid(matches.length===1)
  const file=matches[0]
  valid(fs.realpathSync.native(file)===file)
  const stat=checkedFile(file)
  valid(stat&&stat.size>0&&stat.size<=64*1024*1024)
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW)
  try{
    const live=fs.fstatSync(fd)
    valid(live.ino===stat.ino&&live.dev===stat.dev&&live.size===stat.size)
    const raw=fs.readFileSync(fd)
    valid(raw.length===stat.size)
    return raw.toString('utf8').trim().split('\n').map(line=>JSON.parse(line))
  }finally{fs.closeSync(fd)}
}
function finalText(rows,a,root,prompt){
  const turn=rows.filter(row=>row.sessionId===a.claudeSessionId&&
    Date.parse(row.timestamp)>=Date.parse(a.dispatchAt)&&Date.parse(row.timestamp)<=Date.parse(a.unknownAt))
  const users=turn.filter(row=>row.type==='user'&&typeof row.message?.content==='string')
  const first=users[0],end=turn.at(-1)
  valid(users.length===1&&first.cwd===root&&first.message.role==='user'&&first.message.content===prompt&&
    first.uuid&&!first.isSidechain&&end?.uuid&&end.type==='assistant'&&end.message?.role==='assistant'&&
    end.message.stop_reason==='end_turn'&&Array.isArray(end.message.content))
  const chain=new Map()
  for(const row of turn)if(row.uuid){valid(!chain.has(row.uuid));chain.set(row.uuid,row)}
  for(let row=end;row!==first;){
    valid(row&&!row.isSidechain&&chain.delete(row.uuid))
    row=chain.get(row.parentUuid)
  }
  const parts=end.message.content.filter(part=>part.type==='text')
  valid(parts.length===1&&typeof parts[0].text==='string'&&!secret.test(parts[0].text))
  return {text:parts[0].text.trim(),from:first.uuid,to:end.uuid}
}
const signature=(s,a,proof)=>digest([s.stepId,s.taskId,s.submissionId,s.l2SubmissionHash,s.bindingRev,
  a.attemptId,a.inputHash,a.claudeSessionId,a.unknownAt,proof])
function recover(ctx,stepId,attemptId,evidence){
  const {p,b}=ctx,s=one(b.steps,'stepId',stepId),a=one(b.attempts,'attemptId',attemptId)
  const t=one(b.tasks,'taskId',s.taskId),m=get(p,s.ownerId)
  const seat=require('../v2/instances').physical(m,s)
  valid(t.l2&&s.kind==='review'&&s.state==='reconciling'&&s.activeAttemptId===attemptId&&
    a.taskId===t.taskId&&a.stepId===stepId&&a.memberId===m.id&&a.providerId==='claude'&&m.provider===a.providerId&&
    a.status==='unknown'&&a.reason==='INVALID_SCOPE'&&a.planRev===t.planRev&&a.bindingRev===s.bindingRev&&
    binding(p,m)===s.bindingRev&&a.sessionId===seat.currentSessionId&&a.claudeSessionId===a.sessionId&&
    !a.resultRef&&!a.pendingIssue&&!a.incompleteResponse&&!a.reconciliation&&!s.pauseAfterCheck&&!t.paused)
  require('../l2/review').check(b,t,s,one(t.submissions,'submissionId',s.submissionId))
  const notes=require('./state-sessions').notes(p,b,seat,t.taskId)
  let {materials}=pack(p,b,t,s,null,true,notes,a.access)
  const matches=()=>digest([materials,a.inputRefs,s.dependsOn,s.bindingRev])===a.inputHash
  if(!matches())materials=pack(p,b,t,s,null,true,[],a.access).materials
  valid(matches())
  const mails=a.inputRefs.map(id=>one(b.messages,'messageId',id))
  const prompt=inputs({p,b,t,s,a,m:seat,materials,mails}).map(row=>row.role+'\n'+row.content).join('\n\n')
  const answer=finalText(transcript(a.claudeSessionId),a,p.root,prompt)
  const result=decode(answer.text,'review')
  valid(!result.repaired&&result.meta?.submissionId===s.submissionId&&result.meta.verdict==='revise'&&
    Object.keys(result.meta).every(k=>['submissionId','verdict','affected'].includes(k))&&Array.isArray(result.meta.affected))
  result.outputUnits=answer.text.length
  const proof={attemptId,outcome:'succeeded',terminated:true,effects:'cleared',result,
    evidence:evidence+'\nClaude · '+digest([a.claudeSessionId,prompt,answer])}
  issued.set(proof,signature(s,a,proof))
  return proof
}
function verified(proof,s,a){
  return issued.has(proof)&&issued.get(proof)===signature(s,a,proof)
}
module.exports={recover,verified,finalText}
