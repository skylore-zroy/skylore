'use strict'
// Only the generated "review" fixture enters this allowlist. Preserve native
// field names and timestamp units, replacing identifiers consistently.
const pick=(row,keys)=>Object.fromEntries(keys.split(' ').filter(k=>row[k]!==undefined).map(k=>[k,row[k]]))
module.exports=function capture({initial,notified,q,progress,task,inbox,mine}){
  function status(value){
    const row=value.projects.find(x=>x.projectId===q.projectId)
    return {...pick(value,'state asOf stale cursor'),projects:[{
      ...pick(row,'projectId name projectRev state asOf stale'),
      members:row.members.map(m=>pick(m,'id name position role')),
      tasks:row.tasks.map(t=>pick(t,'taskId displayNo phase paused planRev l2')),
      attempts:row.attempts.map(a=>pick(a,'taskId stepId attemptId memberId state lastProgressAt'))
    }]}
  }
  const packet={
    schema:'skylore-board-reads/v1',
    'status.read':status(initial),
    'events.subscribe':status(notified),
    'progress.read':{asOf:progress.asOf,items:progress.items.map(t=>({
      ...pick(t,'taskId title phase planRev updatedAt'),
      steps:t.steps.map(s=>pick(s,'stepId ownerId title state reason next updatedAt'))
    }))},
    'task.read':{
      ...pick(task,'taskId phase planRev paused pendingDecision result l2'),
      steps:task.steps.map(s=>({...pick(s,'stepId kind state memberId source attemptId'),
        expected:pick(s.expected,'planRev stepRev')})),
      attempts:task.attempts.map(a=>pick(a,'attemptId stepId memberId status deliveryState retryOf reason claimedAt preparingAt dispatchAt finishedAt')),
      reviews:task.reviews.map(r=>pick(r,'submissionId planRev verdict'))
    },
    'l2.read':{
      ...pick(inbox,'taskId total l2'),
      letters:inbox.letters.map(m=>pick(m,'taskId stepId id kind from to createdAt readAt text planRev')),
      reviews:inbox.reviews.map(r=>pick(r,'submissionId planRev verdict'))
    },
    'l2.mine':{total:mine.total,tasks:mine.tasks.map(t=>pick(t,'taskId title displayNo phase paused'))}
  }
  const ids=new Map()
  return JSON.stringify(packet,(k,v)=>{
    if(typeof v!=='string'||!/^([0-9a-f]{64}|[0-9a-f-]{36})$/.test(v))return v
    if(!ids.has(v))ids.set(v,'demo-'+String(ids.size+1).padStart(3,'0'))
    return ids.get(v)
  },2)+'\n'
}
