'use strict'
const {test,assert,temp,id,gate,delay,core,state,native,project}=require('./suite.cjs')
const {Host}=require('../../../src/v2/host')
const {inputs}=require('../../../src/v2/adapter')
const {policy,recover}=require('../../../src/l0/host-recovery')
const {openThread}=require('../../../src/native')
const memory=require('../../../src/v2/context')
const fresh={action:'create',contextMode:'fresh'}

test('preview is a local read, stale choices fail, selects and switch-back survive reopening',t=>{
  const a=project(t),base=a.list(),rev=a.read().db.revision
  const query=a.prepare({...fresh,providerId:'fixtureB',model:'modelB'})
  assert.equal(a.read().db.revision,rev)
  assert.throws(()=>a.op('sessions.commit',{...query,choice:fresh},id()),{code:'STALE_PREVIEW'})
  assert.throws(()=>a.prepare({...fresh,providerId:'fixtureB',model:'wrong'}),{code:'UNSUPPORTED_CAPABILITY'})
  assert.throws(()=>a.prepare({...fresh,providerId:'codex'}),{code:'UNSUPPORTED_CAPABILITY'})
  assert.throws(()=>a.prepare({...fresh,references:[]}),{code:'INVALID_INPUT'})
  assert.throws(()=>a.prepare({action:'create',contextMode:'inherit'}),{code:'UNSUPPORTED_CAPABILITY'})
  assert.throws(()=>a.prepare({action:'select',sessionId:a.read().p.members[2].currentSessionId}),{code:'NOT_FOUND'})
  const result=a.op('sessions.commit',query,'same')
  assert.deepEqual(a.op('sessions.commit',query,'same'),result)
  assert.throws(()=>a.op('sessions.commit',{...query,choice:fresh},'same'),{code:'ID_REUSE'})
  assert.throws(()=>a.op('sessions.commit',query,'new'),{code:'STALE_REVISION'})
  assert.deepEqual(a.op('command.read',{commandId:'same'}).receipt,result)
  assert.equal(result.routeRev,2)
  assert.equal(result.priorSessionId,base.currentSessionId)
  assert.ok(result.warnings.includes('NATIVE_HISTORY_NOT_TRANSFERRED'))
  assert.equal(a.change({action:'switchBack'}).sessionId,base.currentSessionId)
  assert.equal(a.change({action:'select',sessionId:result.sessionId}).routeRev,4)
  const p=state.openProject(a.args).load().projects[0],m=p.members[0]
  assert.equal(m.id,a.memberId)
  assert.equal(m.provider,'fixtureB')
  assert.equal(m.currentSessionId,result.sessionId)
  assert.equal(m.bindingHistory.length,3)
  assert.equal(m.sessions.length,2)
})
test('fresh forbids old context and handoff only admits selected live revisions, including after revoke',t=>{
  const a=project(t)
  a.edit(({p,b})=>{
    p.memory='OLD_PROJECT'
    p.members[0].memory='OLD_MEMBER'
    memory.edit(b,p,{layer:'project',text:'SELECTED'})
    memory.edit(b,p,{layer:'member',memberId:p.members[1].id,text:'OTHER_MEMBER'})
  })
  const reference=a.list().references.find(r=>r.title==='SELECTED')
  assert.equal(a.list().references.length,3)
  const choice={action:'create',contextMode:'handoff',references:[{entryId:reference.entryId,revision:1}]}
  const preview=a.prepare(choice)
  a.edit(({p,b})=>memory.edit(b,p,{id:reference.entryId,revision:1,text:'EDITED'}))
  assert.throws(()=>a.op('sessions.commit',preview,'stale'),{code:'MEMORY_CHANGED'})
  choice.references[0].revision=2
  a.change(fresh)
  function notes(){
    const {p,b}=a.read()
    return state.notes(p,b,p.members[0])
  }
  assert.deepEqual(notes(),[])
  const other=a.read().b.memories[1]
  assert.throws(()=>a.prepare({...choice,references:[{entryId:other.id,revision:1}]}),{code:'MEMORY_CHANGED'})
  a.change(choice)
  assert.deepEqual(notes().map(n=>n.text),['EDITED'])
  a.edit(({p,b})=>memory.edit(b,p,{id:reference.entryId,revision:2},true))
  assert.deepEqual(notes(),[])
})
test('a real Host pins old stream, tools and usage while changing default, fresh and handoff stay isolated',async t=>{
  const a=project(t),{store,projectId,profiles}=a
  const config={...a.args,workerEpoch:1,instanceId:id()}
  const view={viewId:id(),workspace:'isolated',projectId,valid:()=>true}
  const old=a.list(),entered=gate(),resume=gate(),calls=[],errors=[]
  const host=new Host(store,{...policy(config,profiles,view.workspace),profiles:()=>profiles,
    trusted:()=>true,changed(){},error:e=>errors.push(e),execute:async(job,api)=>{
      const [system,user]=inputs(job)
      const call={wire:system.content+'\n'+user.content,provider:job.m.provider,sessionId:job.a.sessionId}
      calls.push(call)
      api.prepare();api.dispatch()
      if(calls.length===1){
        api.activity();entered.resolve()
        await resume.promise
        api.stream({text:'OLD_REPLY'})
        api.tool('OLD_TOOL')
        api.usage({input:11,output:1})
        return {text:'OLD_REPLY'}
      }
      return {text:'NEW_REPLY'}
    }})
  t.after(()=>{resume.resolve();host.close()})
  recover(host,config,profiles,view.workspace)
  const send=(text,commandId,bindingRev=a.list().bindingRev)=>host.request({v:2,type:'command',projectId,
    viewId:view.viewId,commandId,op:'inbox.submit',payload:{memberId:a.memberId,bindingRev,intent:'question',text}},view)
  const wait=async n=>{
    for(let i=0;i<300;i++){
      if(a.read().b.attempts.filter(x=>x.status==='succeeded').length===n)return
      await delay(5)
    }
    assert.fail(JSON.stringify(errors.map(e=>e.stack))+' '+JSON.stringify(a.read().b.attempts.map(x=>x.status)))
  }
  a.edit(({p,b})=>{
    p.memory='OLD_PROJECT'
    p.members[0].memory='OLD_MEMBER'
    memory.edit(b,p,{layer:'project',text:'SELECTED_REFERENCE'})
    memory.edit(b,p,{layer:'project',text:'OLD_NOTE'})
  })
  const original=await send('OLD_REQUEST','message1')
  await entered.promise
  const changeRole={memberId:a.memberId,role:'项目交付方',expectedBindingRev:old.bindingRev}
  assert.throws(()=>a.op('members.role',changeRole,'role'),{code:'BUSY'})
  const result=a.change({...fresh,providerId:'fixtureB'})
  assert.equal(result.pinnedAttempts.length,1)
  const [pin]=result.pinnedAttempts
  assert.equal(pin.sessionId,old.currentSessionId)
  assert.equal(pin.taskId,original.taskId)
  assert.deepEqual(await send('OLD_REQUEST','message1',old.bindingRev),original)
  await send('第二次询问','message2')
  assert.equal(calls.length,1)
  resume.resolve()
  await wait(2)
  const ref=a.list().references.find(x=>x.title==='SELECTED_REFERENCE')
  a.change({action:'create',contextMode:'handoff',references:[{entryId:ref.entryId,revision:ref.revision}]})
  await send('第三次询问','message3')
  await wait(3)
  const role=a.op('members.role',{...changeRole,expectedBindingRev:a.list().bindingRev},'role')
  assert.equal(role.role,changeRole.role)
  assert.equal(calls[0].provider,'fixture')
  assert.equal(calls[1].provider,'fixtureB')
  assert.equal(calls[1].sessionId,result.sessionId)
  assert.doesNotMatch(calls[1].wire,/OLD_|SELECTED_REFERENCE/)
  assert.match(calls[2].wire,/SELECTED_REFERENCE/)
  assert.doesNotMatch(calls[2].wire,/OLD_|NEW_REPLY/)
  const {b}=a.read()
  assert.equal(b.attempts.length,3)
  assert.equal(b.attempts[0].sessionId,old.currentSessionId)
  for(const row of [b.messages.find(m=>m.text==='OLD_REPLY'),b.evidence.find(e=>e.kind==='tool'),b.usage[0]])
    assert.equal(row.attemptId,pin.attemptId)
  assert.deepEqual(errors,[])
})
test('native inheritance checks an opaque completed turn and a verified fork before saving the new thread',async t=>{
  const a=project(t,{fixture:false,profiles:native})
  const source=id(),turnId=id(),target=id(),before=a.list()
  function record(completed){
    a.edit(({p,b,db})=>{
      const m=p.members[0],room=core.boundRoom(p,m)
      core.saveNative(db,p,room,m,{id:source,cwd:p.root,title:'合成原生对话'})
      room.v2InitialThreadId=source
      const row={attemptId:id(),status:'succeeded',deliveryState:'acknowledged',memberId:m.id,
        sessionId:room.id,providerId:m.provider}
      b.attempts.push(row)
      state.nativeProof(p,m,row,{kind:'turn',threadId:source,turnId})
      state.nativeProof(p,m,row,{kind:'end',threadId:source,turnId,completed})
    })
  }
  record(false)
  assert.equal(a.list().sessions[0].throughTurnId,undefined)
  record(true)
  const {throughTurnId}=a.list().sessions[0]
  assert.ok(throughTurnId&&throughTurnId!==turnId)
  assert.ok(!JSON.stringify(a.list()).includes(source))
  const choice={action:'create',contextMode:'inherit',providerId:'codex',model:'offline-model',
    sourceSessionId:before.currentSessionId,throughTurnId}
  assert.throws(()=>a.prepare({...choice,throughTurnId:id()}),{code:'INCOMPLETE_HISTORY'})
  assert.throws(()=>a.prepare({...choice,providerId:'alternate',model:undefined}),{code:'UNSUPPORTED_CAPABILITY'})
  a.change(choice)
  const {p}=a.read(),m=p.members[0],cwd=p.root
  assert.equal(m.codexModel,'offline-model')
  assert.equal(core.boundRoom(p,m).codexThread,undefined)
  const inherit=state.nativeSource(p,m),saved=[],calls=[]
  assert.deepEqual(inherit,{id:source,cwd,through:turnId})
  const options={cwd,inherit,model:m.codexModel,signal:new AbortController().signal,
    save:record=>saved.push(record)}
  let last={id:turnId,status:'completed'},active=false,parent=source
  const request=async(method,params)=>{
    calls.push(method)
    if(method==='thread/read')return {thread:{id:source,cwd,status:{type:active?'active':'idle'}}}
    if(method==='thread/turns/list')return {data:[last]}
    if(method==='thread/fork'){
      assert.equal(params.lastTurnId,turnId)
      return {thread:{id:target,cwd,forkedFromId:parent}}
    }
    assert.equal(method,'thread/name/set')
  }
  active=true
  await assert.rejects(openThread(request,options))
  active=false;last.status='interrupted'
  await assert.rejects(openThread(request,options))
  last.status='completed';last.id=id()
  await assert.rejects(openThread(request,options))
  assert.equal(calls.includes('thread/fork'),false)
  last.id=turnId;parent=id()
  await assert.rejects(openThread(request,options))
  assert.equal(saved.length,0)
  parent=source
  assert.equal(await openThread(request,options),target)
  assert.equal(saved[0].forkedFromId,source)
  assert.equal(saved[0].through,turnId)
  assert.ok(!calls.some(c=>['thread/resume','thread/start','turn/start'].includes(c)))
  a.edit(({p,db})=>core.saveNative(db,p,core.boundRoom(p,p.members[0]),p.members[0],saved[0]))
  const live=a.read().p
  assert.equal(state.nativeSource(live,live.members[0]),undefined)
  assert.equal(live.rooms.find(r=>r.id===before.currentSessionId).codexThread.id,source)
})

test('provider changes keep access scoped to the member and do not restore a revoked grant from an old session',t=>{
  const a=project(t,{fixture:false,profiles:native})
  const initial=a.list()
  a.edit(({p})=>p.members[0].access='full')
  assert.throws(()=>a.op('sessions.preview',{memberId:a.memberId,bindingRev:initial.bindingRev,expectedRouteRev:1,
    choice:fresh}),{code:'BINDING_CHANGED'})
  const old=a.list()
  a.change({...fresh,model:'offline-model'})
  assert.equal(a.read().p.members[0].access,'full')
  a.edit(({p})=>p.members[0].access='readOnly')
  a.change({...fresh,providerId:'alternate'})
  const {p}=a.read()
  assert.equal(core.memberAccess(p,p.members[0]),'native')
  const routed=state.routed(p,[{id:a.memberId,sessionId:old.currentSessionId,routeRev:old.routeRev}])
  assert.equal(core.memberAccess(routed,routed.members[0]),'readOnly')
  assert.equal(p.members[0].provider,'alternate')
  assert.equal(routed.members[0].provider,'codex')
  a.change({action:'select',sessionId:old.currentSessionId})
  assert.equal(a.read().p.members[0].access,'readOnly')
})

test('a native thread saved after a switch belongs to its original pinned room and completed attempt',async t=>{
  const a=project(t,{fixture:false,profiles:native})
  const {store,projectId,profiles}=a,config={...a.args,workerEpoch:1,instanceId:id()}
  const view={viewId:id(),workspace:'isolated',projectId,valid:()=>true}
  const ready=gate(),start=gate(),threadId=id(),turnId=id(),old=a.list(),errors=[]
  const host=new Host(store,{...policy(config,profiles,view.workspace),profiles:()=>profiles,
    trusted:()=>true,changed(){},error:e=>errors.push(e),execute:async(job,api)=>{
      api.prepare()
      ready.resolve()
      await start.promise
      await api.save({id:threadId,cwd:job.p.root,title:'合成会话'})
      api.dispatch()
      api.native({kind:'turn',threadId,turnId})
      api.native({kind:'end',threadId,turnId,completed:true})
      return {text:'合成回复'}
    }})
  t.after(()=>{start.resolve();host.close()})
  recover(host,config,profiles,view.workspace)
  await host.request({v:2,type:'command',projectId,viewId:view.viewId,commandId:id(),op:'inbox.submit',
    payload:{memberId:a.memberId,bindingRev:old.bindingRev,intent:'question',text:'保留原生记录'}},view)
  await ready.promise
  const result=a.change({...fresh,providerId:'alternate'})
  assert.equal(result.pinnedAttempts.length,1)
  start.resolve()
  for(let i=0;i<200&&a.read().b.attempts[0]?.status!=='succeeded';i++)await delay(5)
  assert.deepEqual(errors,[])
  const {p,b}=a.read()
  assert.equal(b.attempts[0].status,'succeeded')
  assert.equal(b.attempts[0].sessionId,old.currentSessionId)
  assert.equal(p.rooms.find(r=>r.id===old.currentSessionId).codexThread.id,threadId)
  assert.equal(core.boundRoom(p,p.members[0]).codexThread,undefined)
  assert.equal(p.members[0].currentSessionId,result.sessionId)
  assert.ok(a.list().sessions.find(x=>x.sessionId===old.currentSessionId).throughTurnId)
  assert.equal(a.change({action:'switchBack'}).bindingRev,old.bindingRev)
})
