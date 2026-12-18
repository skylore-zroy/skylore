'use strict'

const {AsyncLocalStorage}=require('node:async_hooks')
const {id,digest,need,str}=require('../v2/common')
const {fields,secret,publicText}=require('./state-files')

class Approvals{
  constructor(changed,restoreDsh,restoreReview){
    this.restoreReview=restoreReview
    this.restoreDsh=restoreDsh
    this.context=new AsyncLocalStorage()
    this.changed=changed
    this.pending=new Map()
    this.commands=new Map()
  }
  list(){return [...this.pending.values()].map(c=>c.info)}
  async request(command,send){
    const {commandId:cid}=command
    const key=digest([command.op,command.payload])
    const old=this.commands.get(cid)
    if(old){
      need(old.key===key,'ID_REUSE')
      return old.first
    }
    const slot={cid,key}
    const pending=new Promise(resolve=>{slot.wait=resolve})
    slot.done=this.context.run(slot,send).finally(()=>this.commands.delete(cid))
    slot.first=Promise.race([slot.done,pending])
    this.commands.set(cid,slot)
    return slot.first
  }
  ask(op,detail,attempt,mayMarkUnsent=false){
    if(this.closed||typeof detail!=='string'||detail.length>2000||secret.test(detail))return Promise.resolve()
    const slot=['tool','issue.verify'].includes(op)?null:this.context.getStore()
    const challengeId=id()
    const info={challengeId,op,commandId:slot?.cid,attemptId:attempt?.attemptId,
      stepId:attempt?.stepId,detailHash:digest(detail),summary:detail,mayMarkUnsent}
    const reply=new Promise(resolve=>{
      const done=value=>{
        clearTimeout(timer)
        this.pending.delete(challengeId)
        resolve(value)
        this.changed()
      }
      const timer=setTimeout(done,300000)
      timer.unref()
      this.pending.set(challengeId,{info,done,slot})
    })
    slot?.wait({commandId:slot.cid,committed:false,state:'pending_approval',challengeId})
    this.changed()
    return reply
  }
  confirm=async(op,detail)=>!!(await this.ask(op,detail))?.approve
  verify=async(s,a,{mayMarkUnsent})=>{
    const recoverable=this.restoreDsh&&a.providerId==='dsh'&&['INVALID_INPUT','INVALID_CONTROL'].includes(a.reason)&&s.kind==='work'
    const review=this.restoreReview&&a.providerId==='claude'&&a.reason==='INVALID_SCOPE'&&s.kind==='review'
    const reply=await this.ask('attempt.reconcile','核对原轮次已终止及外部影响。可登记未知、核清失败或有凭据的未发。'+
      (recoverable?'也可指定已完成的 DSH 原生会话，核验派工、时序与交接信后恢复原结果。':'')+
      (review?'可核对 Claude 原会话、派工和送审版本，恢复原退修意见。':''),a,mayMarkUnsent)
    if(!reply?.approve)return
    if(reply.outcome==='claude_review'){
      need(review,'RECONCILE_REQUIRED')
      return this.restoreReview(s,a,reply.evidence)
    }
    if(reply.outcome==='dsh_completed'){
      need(recoverable,'RECONCILE_REQUIRED')
      return this.restoreDsh(s,a,reply.dshSession,reply.evidence)
    }
    const {outcome,evidence}=reply
    return {attemptId:a.attemptId,outcome,terminated:outcome!=='unknown',evidence,
      effects:outcome==='unknown'?'unknown':outcome==='not_sent'?'none':'cleared'}
  }
  verifyIssue=async(s,a,detail)=>{
    const reply=await this.ask('issue.verify','核对本次工作已终止且外部影响已清。'+detail.reason,a)
    if(reply?.approve)return {attemptId:a.attemptId,terminated:true,effects:'cleared',evidence:reply.evidence}
  }
  async respond(payload){
    fields(payload,['challengeId','approve','outcome','evidence','dshSession'])
    const item=this.pending.get(str(payload.challengeId,128))
    need(item,'STALE_APPROVAL')
    need(typeof payload.approve==='boolean','INVALID_INPUT')
    if(payload.approve&&item.info.attemptId){
      publicText(payload.evidence,500)
      if(item.info.op==='attempt.reconcile')need(['unknown','failed'].includes(payload.outcome)||
        payload.outcome==='not_sent'&&item.info.mayMarkUnsent||
        payload.outcome==='claude_review'&&this.restoreReview||
        payload.outcome==='dsh_completed'&&this.restoreDsh&&typeof payload.dshSession==='string','RECONCILE_REQUIRED')
    }
    item.done(payload)
    if(item.slot){
      try{await item.slot.done}catch(e){
        if(payload.approve)throw e
      }
    }
    return {challengeId:item.info.challengeId,approved:payload.approve,commandId:item.slot?.cid}
  }
  close(){
    this.closed=true
    for(const item of this.pending.values())item.done()
  }
}
module.exports={Approvals}
