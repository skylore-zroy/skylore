'use strict'
const {now,need,str,event,message,digest}=require('./common')
const flow=require('./flow')
const clean=s=>s.normalize('NFKC').trim().replace(/[\s，,。!！、.]+/gu,'')
const positive=/^(?:(?:我|本人)?(?:已经|已)?(?:确认|同意|批准|认可|通过)(?:(?:这个|本次|本版|这版|当前|该)?(?:方案|设计|提案|版本|计划))?(?:通过|了)?|(?:这版|当前|这个|本版)?(?:方案|设计|版本|提案)(?:可以|通过|没问题|可行|确认|批准)(?:了)?|好的?|可以|没问题|行|就按(?:这个|这版|方案|计划)(?:来|做)?)?(?:(?:请|现在|可以|就|那就|按(?:这个|这版|方案|计划))*(?:继续|接着|恢复|开始|开工|实施|执行|动手|推进|开发|做)+(?:吧|了|下去)?)?$/u
function affirmative(text,design=false){
  const s=clean(str(text,2400))
  return !!s&&positive.test(s)&&(!design||/方案|设计|提案|版本|继续|开工|开始|实施|执行|动手|推进|开发|就按/u.test(s))
}
function record({p,b},t,s,op,text){
  const resume=op.endsWith('.continue')
  if(text!=null){
    str(text,2400)
    if(resume)need(affirmative(text),'INVALID_INPUT','请明确要继续的事项')
  }
  const row=message(p,b,'user',text??(resume?'继续':'暂停'),{taskId:t.taskId,stepId:s?.stepId,planRev:t.planRev,
    channel:'control',action:op,recipientIds:[s?.ownerId||p.leaderId]})
  t.controlAt=row.createdAt
  if(s){
    s.changedAt=row.createdAt
    s.intervention={messageId:row.messageId,text:row.text,sha256:digest(row.text),planRev:t.planRev,stepId:s.stepId}
  }
}
function task(ctx,t,op,x){
  const pause=op==='task.pause'
  need(t.planRev===x.planRev&&!!t.paused!==pause&&!t.question&&!['delivery_ready','delivered'].includes(t.phase),'STALE_REVISION')
  record(ctx,t,null,op,x.text)
  if(!pause&&x.reviewViaDelivery!==undefined)require('../l2/review').upgrade(ctx,t,x.reviewViaDelivery)
  t.paused=pause
  event(ctx.b,pause?'task.paused':'task.continued',{taskId:t.taskId,planRev:t.planRev})
  flow.refresh(ctx.b,t)
  return {taskId:t.taskId,paused:t.paused,planRev:t.planRev}
}
function localQuestion(text){
  return /^(?:(?:请|帮我|麻烦|想|我想|看下|看看|查下|查看|查一下|告诉我|汇报|说下|一下|现在|目前|项目|任务|开发|整体|的|当前|我们|到|什么|最新|本轮)*)(?:进度|进展|做到哪|还差多少|谁在做|谁在等)(?:怎么样|如何|多少|了|儿|里|一步|怎样|是什么|呢|啊|吗|请汇报|还有多少|还差多少)*[?？]*$/u.test(clean(text))
}
function reply(ctx,t,i,view){
  const {p,b}=ctx
  const report=require('./records').progress(view)
  const rows=report.items.map(r=>[r.title,r.updatedAt||'更新时间未知',r.phase,
    r.steps.filter(s=>!['succeeded','superseded'].includes(s.state)).map(s=>{
      const member=view.members.find(x=>x.id===s.ownerId)
      return [member?.alias||member?.name||'未知',s.title,s.reason,s.next].join(' · ')
    }).join('，')||'下一步未知'].join(' · '))
  message(p,b,p.leaderId,['来自工作台记录 '+report.asOf,...(rows.length?rows:['暂无任务记录，进度未知'])].join('\n'),
    {taskId:t.taskId,channel:'answer',local:true,recipientIds:['user']})
  t.phase=i.state='answered'
  i.inboxRev++
  event(b,'progress.answered',{taskId:t.taskId,inboxId:i.inboxId})
}
// A local wait names the affected work. A bare "等我确认" has no
// such target and remains a task-wide condition. Fail closed on no match.
function scoped(text){
  const waits=[]
  const remaining=text.replace(/(^|[，,；;。！!\n])\s*(?:仅|只有|只让|让)?(?:步骤|事项)?[ \t]*[「“"]?([\p{L}\p{N}_.-]{1,32}?)[」”"]?[ \t]*(?:这一步|这项|部分|工作)?(?:先|要|需要|必须|请)?(?:等|等到|待)(?:我|本人)(?:确认|批准|同意)(?:后再(?:开始|执行|做|实施|开工))?(?=$|[，,；;。！!\n])/gu,(raw,prefix,name)=>{
    if(/^(?:都|全部|所有|整体|项目|任务|方案|设计|先做方案|开工前|实施前|先|必须|需要|要|请|先做设计)$/u.test(name)||/无需|不用|不必|不要|不需要|先做|先出/u.test(name))return raw
    waits.push({name,text:raw.slice(prefix.length),sha256:digest(text)})
    return prefix
  })
  return {remaining,waits}
}
function applyWaits(ctx,t,steps,jobs){
  if(t.designPending)return
  const waits=[t.goal,...(t.adoption?.manifest.supplements||[])].flatMap(x=>scoped(x).waits)
  for(const wait of waits){
    // A step key takes priority over incidental mentions in other titles.
    const exact=steps.find(s=>s.key===wait.name)
    let matches=exact?[exact]:steps.filter((s,i)=>
      [s.domain,ctx.p.members.find(m=>m.id===s.ownerId)?.name,jobs[i]?.waitScope].includes(wait.name))
    if(!matches.length){
      matches=steps.filter(s=>s.title.includes(wait.name))
      need(matches.length===1,'TARGET_REQUIRED','请明确等待的事项')
    }
    matches=matches.filter(s=>s.state!=='succeeded')
    need(matches.length,'TARGET_REQUIRED','未找到用户要求等待的事项')
    for(const s of matches){
      s.userWait={...wait,sourceId:t.inboxId,planRev:t.planRev,stepId:s.stepId}
      flow.transition(ctx.b,s,'paused')
    }
  }
}
module.exports={affirmative,record,task,localQuestion,reply,scoped,applyWaits}
