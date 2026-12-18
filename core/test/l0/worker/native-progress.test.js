'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),zlib=require('node:zlib')
const {randomUUID:id}=require('node:crypto')
const {signal,observe}=require('../../../src/l0/native-progress')
const now=Date.now(),root='/a/b',memberId=id(),taskId=id(),stepId=id()
const m={id:memberId,provider:'dsh',role:'工程师'}
const a={attemptId:id(),state:'sent',memberId,taskId,stepId,sessionId:id(),lastProgressAt:now-1000}
const prompt='system\n.skylore/agents/'+memberId+'/\n\nuser\n'+JSON.stringify({required:{taskId,planRev:1}})
const header={type:'session',createdAt:now-900,cwd:root}
const rows=[header,{type:'turn/start',time:now-850},{type:'user/message',data:{content:[{text:prompt}]},time:now-800},
  {type:'tool/result',time:now-1,data:{private:'never sent'}}]
test('Only live, unambiguous, matching native activity yields a timestamp',t=>{
  const home=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'board-signal-'))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  const dir=path.join(home,'.dsh/sessions/--a-b--','session-'+id())
  fs.mkdirSync(dir,{recursive:true})
  const put=values=>fs.writeFileSync(path.join(dir,'session.v4.jsonl.zstd'),zlib.zstdCompressSync(Buffer.from(values.map(x=>JSON.stringify(x)).join('\n'))))
  const probe=(active=[a])=>{
    const project={state:'ready',root,members:[m],attempts:active}
    const step={stepId,ownerId:memberId,state:'starting',reason:'starting'}
    observe(project,{items:[{taskId,planRev:1,steps:[step]}]},home,now)
    return step.nativeActivity
  }
  put(rows)
  assert.deepEqual(probe(),{attemptId:a.attemptId,at:now-1})
  assert.equal(probe([{...a,state:'retry_wait'}]),undefined)
  assert.equal(probe([a,{...a,attemptId:id(),stepId:id()}]),undefined)
  for(const changes of [{taskId:id()},{memberId:id()},{lastProgressAt:now}])
    assert.equal(signal(rows,{root},{...a,...changes},m,1,now),undefined)
  assert.equal(signal(rows,{root},a,m,2,now),undefined)
  assert.equal(signal(rows,{root},a,m,1,now+120001),undefined)
  put([...rows,{type:'turn/end'}]);assert.equal(probe(),undefined)
  put(rows.slice(0,-1));assert.equal(probe(),undefined)
  put([{...header,cwd:'/other'},...rows.slice(1)]);assert.equal(probe(),undefined)
})
test('Claude activity requires the current session and stops on a terminal reply',()=>{
  const person={...m,provider:'claude'}
  const user={sessionId:a.sessionId,type:'user',timestamp:new Date(now-700).toISOString(),cwd:root,message:{content:prompt}}
  const reply={sessionId:a.sessionId,type:'assistant',timestamp:new Date(now-100).toISOString(),message:{role:'assistant',stop_reason:'tool_use'}}
  const read=last=>signal([user,last],{root},a,person,1,now)
  assert.equal(read(reply),now-100)
  assert.equal(read({...reply,sessionId:id()}),undefined)
  assert.equal(read({...reply,message:{...reply.message,stop_reason:'end_turn'}}),undefined)
})
