'use strict'
const test=require('node:test')
const {randomUUID}=require('node:crypto')
const {create,assert,standard}=require('../helper.cjs')
const {binding}=require('../../src/v2/common')

test('L2 占用时仅续接未送达的一轮，保留原生书签与岗位绑定',async t=>{
  const original=randomUUID(),next=randomUUID(),through=randomUUID()
  const attempts=[]
  const h=create(t,standard,{mailboxDelay:0,execute:async(j,api)=>{
    if(j.s.kind==='work'){
      attempts.push(!!api.saveBranch)
      if(attempts.length===1)throw Object.assign(Error('占用'),{code:'CODEX_WRITER_BUSY'})
      await api.saveBranch({id:next,cwd:j.link.cwd,through,skipped:false,forkedFromId:original})
    }
    api.dispatch('fixture-scope')
    api.activity()
    if(j.s.kind==='review')return {text:'通过',meta:{verdict:'pass',submissionId:j.s.submissionId}}
    return standard(j)
  }},db=>{
    const p=db.projects[0]
    p.l2=true
    db.connections.push({id:'codex',kind:'codex',name:'Codex',exe:process.execPath})
    const m=p.members.find(m=>m.name==='丁样本')
    m.provider='codex'
    m.access='full'
    p.rooms.find(r=>r.id===m.boundRoomId).codexThread={id:original,cwd:p.root}
  })
  await h.submit('验证会话续接')
  await h.until(v=>v.tasks[0]?.phase==='delivery_ready'||h.errors.length)
  assert.deepEqual(h.errors,[])
  assert.deepEqual(attempts,[false,true])
  const {p,b}=h.ctx(),w=b.steps.find(s=>s.kind==='work')
  const m=p.members.find(m=>m.id===w.ownerId)
  assert.equal(binding(p,m),w.bindingRev)
  assert.equal(p.rooms.find(r=>r.id===m.boundRoomId).codexThread.id,next)
  assert.equal(p.rooms.filter(r=>r.codexThread?.id===original).length,1)
  assert.equal(b.attempts.filter(a=>a.stepId===w.stepId&&a.dispatchAt).length,1)
})
