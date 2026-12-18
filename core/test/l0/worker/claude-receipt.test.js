'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {finalText,verified}=require('../../../src/l0/claude-receipt')
test('审核只收原派工后同一会话的完整最终公开回复，拒绝串线或伪造',()=>{
  const a={claudeSessionId:'s',dispatchAt:'2026-12-17T10:00:00Z',unknownAt:'2026-12-17T10:00:30Z'}
  const q={sessionId:'s',timestamp:'2026-12-17T10:00:02Z',uuid:'q',type:'user',cwd:'/p',message:{role:'user',content:'原派工'}}
  const r={...q,uuid:'r',parentUuid:'q',type:'assistant',message:{role:'assistant',stop_reason:'end_turn',
    content:[{type:'thinking'},{type:'text',text:'退修'}]}}
  const read=rows=>finalText(rows,a,'/p','原派工')
  assert.equal(read([q,r]).text,'退修')
  for(const patch of [{parentUuid:'r'},{sessionId:'other'},{uuid:'q'},{timestamp:'2026-12-17T10:00:31Z'},
    {message:{...r.message,stop_reason:'max_tokens'}},{isSidechain:true}])assert.throws(()=>read([q,{...r,...patch}]))
  assert.throws(()=>read([q,q,r]))
  assert.throws(()=>read([{...q,cwd:'/other'},r]))
  assert.throws(()=>finalText([q,r],a,'/p','其他派工'))
  assert.equal(verified({outcome:'succeeded'},{},a),false)
})
