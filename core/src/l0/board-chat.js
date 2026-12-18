'use strict'
// Read-only desktop projection, scoped to a successful task.read. Only the
// public channels of the selected task can be included. Never read native
// conversations, tool traces, prompt envelopes or member memories here.
const path=require('node:path')
const {Store}=require('../store')
const {privateDir,checkedFile,secret}=require('./state-files')
const publicChannels=new Set(['request','assignment','answer','progress'])
function clean(text){
  if(typeof text!=='string'||!text.trim())return
  const value=text.normalize('NFKC').replace(/\x60\x60\x60skylore\b[\s\S]*$/ig,'')
  if(secret.test(value)||/-----BEGIN|authorization|cookie\b|(?:api[-_ ]?key|token|password|secret|密码|密钥|令牌)\s*["']?\s*[:=]|gh[pousr]_|github_pat_|AKIA[A-Z0-9]{16}/i.test(value))
    return '［含敏感内容，已隐藏］'
  const out=value.replace(/\[([^\]\n]+)\]\([^\n)]*\)/g,'$1')
    .replace(/(?:https?:\/\/|file:\/+|(?:^|[\s(（\x60])(?:[A-Za-z]:[\\/]|~?\/))[^)\s）\x60]*/g,'［链接或路径］')
    .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b|[A-Za-z0-9_+/=-]{40,}/ig,'［标识］')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').trim()
  return out.length>1400?out.slice(0,1399)+'…':out
}
function project(b,t,view){
  if(!t.l2||t.taskId!==view.taskId||t.planRev!==view.planRev)return
  const ids=new Set(t.roster.map(m=>m.id))
  const {agentId,plannerId,reviewerId}=t.roles
  const owners=new Map(b.steps.filter(s=>s.taskId===t.taskId).map(s=>[s.stepId,s]))
  const attempts=new Map(b.attempts.filter(a=>a.taskId===t.taskId).map(a=>[a.attemptId,a]))
  const steps=new Map(view.steps.map(s=>[s.stepId,s]))
  const routes=[],messages=[],keys=[],checkpoints=[],forwards=new Map()
  const submissions=new Map((t.submissions||[]).map(sub=>[sub.submissionId,sub]))
  for(const s of owners.values()){
    const match=steps.get(s.stepId)
    if(!match||match.state!==s.state||match.kind!==s.kind||match.expected?.stepRev!==s.stepRev||
       match.memberId&&match.memberId!==s.ownerId)return
    if(s.state==='superseded'||!ids.has(s.ownerId))continue
    const info=s.l2Review
    // A bound review step is a reservation, not a dispatch. A verdict
    // belongs to a specific submission and must not leak into a later retry.
    if(s.kind==='review'&&s.ownerId===reviewerId&&info?.sourceStepId&&
       s.planRev===t.planRev&&['item','joint'].includes(info.stage)&&
       !['cancelled','terminated','skipped'].includes(s.state)){
      const src=owners.get(info.sourceStepId),direct=info.direct===true
      const sub=s.submissionId&&submissions.get(s.submissionId)
      const linked=sub&&sub.planRev===s.planRev&&sub.reviewerId===s.ownerId&&sub.stage===info.stage&&
        (!sub.reviewStepId||sub.reviewStepId===s.stepId)&&(!direct||sub.sourceStepId===src?.stepId)
      if(src&&ids.has(src.ownerId)&&src.state!=='superseded'&&src.ownerId!==s.ownerId&&
        (direct?src.kind==='work'&&info.stage==='item'&&src.key&&info.keys?.length===1&&info.keys[0]===src.key&&
          s.dependsOn?.length===1&&s.dependsOn[0].producerStepId===src.stepId:
          src.kind==='delivery'&&src.ownerId===plannerId)&&(!s.submissionId||linked)){
        checkpoints.push({stepId:s.stepId,sourceStepId:src.stepId,stage:info.stage,direct,
          submitted:!!linked,verdict:linked&&s.state==='succeeded'&&sub.reviewStepId===s.stepId&&
            ['pass','revise'].includes(sub.verdict)?sub.verdict:null})
      }
    }
    if(s.kind==='work'&&s.key)keys.push({stepId:s.stepId,key:clean(s.key)?.slice(0,48),
      approved:!!s.approvedSubmissionId&&s.state==='succeeded'&&!s.rejectedSubmissionId})
    // Explicit local sender, submitted artifact, or original assignment.
    let from=s.l2Mail?.from,kind=s.l2Mail?(['consult','reply'].includes(s.l2Mail.type)?s.l2Mail.type:'mail'):null
    if(s.l2Mail?.returnReceipt&&s.state==='succeeded'&&ids.has(from)&&from!==s.ownerId){
      forwards.set(s.stepId,from)
    }
    if(!kind&&s.kind==='brief'&&t.caller){from='user';kind='request'}
    if(!kind&&s.kind==='plan'&&t.briefId){from=agentId;kind='plan'}
    if(!kind&&s.kind==='work'){
      const assignment=b.messages.find(m=>m.taskId===t.taskId&&m.stepId===s.stepId&&
        m.messageId===s.assignmentId&&m.channel==='assignment'&&m.recipientIds.includes(s.ownerId))
      from=assignment?.senderId;kind='assign'
      if(s.continuation&&s.feedback){
        const change=b.events?.findLast(e=>e.taskId===t.taskId&&e.kind==='review.rework'&&e.stepIds?.includes(s.stepId))
        const origin=owners.get(change?.sourceStepId)
        const coordination=origin&&[...owners.values()].findLast(r=>r.kind==='delivery'&&r.state==='succeeded'&&
          r.l2Review?.sourceStepId===origin.stepId&&r.l2Review?.keys?.includes(s.key))
        if(origin){from=coordination?.ownerId||origin.ownerId;kind='repair'}
      }
    }
    if(!kind&&info?.sourceStepId){
      from=owners.get(info.sourceStepId)?.ownerId
      kind=s.kind==='review'?'review':info.stage==='repair'?'revise':'handoff'
    }
    if(!kind&&s.kind==='delivery'&&info?.stage==='item'&&s.dependsOn.length===1){
      from=owners.get(s.dependsOn[0].producerStepId)?.ownerId;kind='handoff'
    }
    // The last two transitions reference a signed submission and a handoff,
    // not a dependency. Link the exact evidence, never a neighbouring event.
    if(!kind&&s.kind==='handoff'&&s.submissionId&&s.ownerId===plannerId){
      const sub=t.submissions?.find(v=>v.submissionId===s.submissionId&&v.verdict==='pass')
      const r=owners.get(sub?.reviewStepId)
      if(r?.kind==='review'&&r.state==='succeeded'&&r.ownerId===reviewerId&&
         r.submissionId===s.submissionId&&r.planRev===s.planRev){
        from=r.ownerId;kind='handoff'
        forwards.set(r.stepId,s.ownerId)
      }
    }
    if(!kind&&s.kind==='summary'){
      const hand=owners.get(s.handoffId)
      if(hand?.kind==='handoff'&&hand.state==='succeeded'&&hand.ownerId===plannerId&&
         s.ownerId===agentId&&hand.submissionId&&hand.submissionId===s.submissionId&&hand.planRev===s.planRev){
        from=hand.ownerId;kind='report'
        forwards.set(hand.stepId,s.ownerId)
      }else if(s.dependsOn?.length===1){
        from=owners.get(s.dependsOn[0].producerStepId)?.ownerId;kind='report'
      }
    }
    if(kind&&from!==s.ownerId&&(ids.has(from)||from==='user')){
      const a=attempts.get(s.activeAttemptId)
      const at=a?.dispatchAt||s.startedAt||(s.state==='succeeded'?a?.claimedAt||s.changedAt:null)
      if(at&&['running','starting','succeeded'].includes(s.state))
        routes.push({from,to:s.ownerId,kind,stepId:s.stepId,at,
          ...(kind==='consult'&&s.l2Mail.returnReceipt&&s.state==='succeeded'&&a?.status==='succeeded'&&
             a.stepId===s.stepId&&a.finishedAt>=at?{replyAt:a.finishedAt}:{})})
    }
  }
  const counts=new Map()
  let left=90000
  for(let i=b.messages.length-1;i>=0&&left>0;i--){
    const m=b.messages[i]
    if(m.taskId!==t.taskId||!publicChannels.has(m.channel)||m.sealed!==true||m.incompleteReason||
       !(ids.has(m.senderId)||m.senderId==='user')||!m.text)continue
    const step=owners.get(m.stepId),a=attempts.get(m.attemptId)
    if(m.channel==='request'&&m.senderId!=='user')continue
    if(m.stepId&&(!step||step.state==='superseded'))continue
    if(['answer','progress'].includes(m.channel)&&(!a||!step||a.stepId!==step.stepId||step.ownerId!==m.senderId||
        !['snapshot','correction',undefined].includes(m.contentKind)))continue
    if(m.channel==='assignment'&&(!step||step.assignmentId!==m.messageId))continue
    const recipients=(m.recipientIds||[]).filter(id=>ids.has(id)||id==='user')
    if(m.channel==='answer'&&a?.attemptId===step?.activeAttemptId&&!recipients.length&&forwards.has(step.stepId))
      recipients.push(forwards.get(step.stepId))
    if(m.channel==='request'&&!recipients.length)recipients.push(agentId)
    const n=counts.get(m.senderId)||0
    if(n>=28&&m.channel!=='assignment')continue
    const text=clean(m.text)
    if(!text)continue
    counts.set(m.senderId,n+1)
    messages.push({from:m.senderId,to:recipients,kind:m.channel,at:m.createdAt,stepId:m.stepId,text})
    left-=text.length
  }
  for(const mail of (b.l2Mail?.messages||[]).slice().reverse()){
    if(left<=0||mail.taskId!==t.taskId||!mail.stepId)continue
    const s=owners.get(mail.stepId)
    if(!s||s.state==='superseded'||s.l2Mail?.id!==mail.messageId||s.l2Mail.from!==mail.senderId||
       !ids.has(s.ownerId)||!(ids.has(mail.senderId)||mail.senderId==='user'))continue
    const text=clean(mail.text)
    if(!text)continue
    messages.push({from:mail.senderId,to:[s.ownerId],kind:'mail',stepId:s.stepId,at:mail.createdAt,text})
    left-=text.length
  }
  return {members:[...ids],agentId,plannerId,reviewerId,keys,checkpoints,routes,messages}
}
function attach(p,view){
  if(!view?.l2||!['ready','needs_reconcile'].includes(p.state))return
  const dir=privateDir(path.join(p.root,'.skylore'),false)
  for(const name of ['team-v2.json','team-v2.json.journal','team-v1.json.lock'])
    if(!checkedFile(path.join(dir,name)))return
  const db=Store.read(dir)
  const [b]=db.boards,[projectRow]=db.projects
  if(!db.authority||db.l0?.fixture!==false||db.projects.length!==1||db.boards.length!==1||
    projectRow.root!==p.root||projectRow.id!==p.projectId||b.projectId!==p.projectId||
    b.l0Worker?.workerEpoch!==p.workerEpoch||db.revision!==p.projectRev)return
  const t=b.tasks.find(row=>row.taskId===view.taskId)
  if(t)view.boardDetail=project(b,t,view)
}
module.exports={attach,project,clean}
