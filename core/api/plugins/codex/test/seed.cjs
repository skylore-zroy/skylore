// Build data before the disposable fixture runtime is started.
const assert=require('node:assert/strict')
const {mkdirSync}=require('node:fs')
const {join}=require('node:path')
const {randomUUID,createHash}=require('node:crypto')
const base=process.cwd()
assert.match(base,/^\/private\/tmp\/sky06-\w{6}$/)
assert.equal(process.env.HOME,base)
assert.equal(process.env.SKYLORE_HOME,join(base,'runtime'))
const seed=require('../../../contract/seed.cjs')
const {openProject}=require('../../../../src/l0/state')
const {profiles}=require('../../../../src/l0/host-connection')
const {board,message,binding,now}=require('../../../../src/v2/common')
const flow=require('../../../../src/v2/flow')
const caller=require('../../../../src/l2/caller')
const dispatch=require('../../../../src/l2/dispatch')
async function main(){
  const root=join(base,'selected'),other=join(base,'other')
  mkdirSync(root,{mode:0o700})
  mkdirSync(other,{mode:0o700})
  const project=await seed.scenario(root)
  const store=openProject({root,projectId:project.projectId,fixture:true,expectStore:true,l2:true,profiles:profiles(true)})
  store.change(db=>{
    const ctx=board(db,project.projectId,false)
    const {p,b}=ctx
    const lead=p.members.find(m=>m.id===p.leaderId)
    const text='核对导出字段'
    const source=message(p,b,'user',text,{recipientIds:[p.leaderId],channel:'request'})
    const input={inboxId:randomUUID(),sourceMessageId:source.messageId,state:'received',text,intent:'new_task',
      memberId:lead.id,bindingRev:binding(p,lead),inboxRev:1,receivedAt:now()}
    b.inbox.push(input)
    flow.link(ctx,input)
    const t=b.tasks.at(-1)
    caller.begin(ctx,t,{plan:'用独立项目验证 Codex 看板',ref:createHash('sha256').update(randomUUID()).digest('hex')})
    flow.refresh(b,t)
    dispatch.send(ctx,t,{key:'test-mail',from:'user',to:p.leaderId,type:'consult',text:'请列出需要核对的字段。'})
  })
  await seed.scenario(other,true)
}
main().catch(()=>{process.exitCode=1})
