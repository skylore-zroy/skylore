'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),net=require('node:net')
const {once}=require('node:events')
const {randomUUID}=require('node:crypto')
const {isolated,until,timeout}=require('../../common/fixture.cjs')
const {endpoint,encode}=require('../../../../src/l0/local')
const {resources,scope}=require('../../../../src/v2/resources')
const {Supervisor}=require('../../../../src/l0/supervisor')
const darwin={skip:process.platform!=='darwin',timeout}

test('a caller lost after writing a real Unix socket frame recovers only by receipt',darwin,async t=>{
  const {root,call,home}=isolated(t)
  const p=await call('open',root),{projectId,workerEpoch,managerId,viewId}=p
  const {socket,secret,instanceId,fixture}=endpoint(home)
  assert.ok(fixture&&path.dirname(socket)===home)
  const commandId=randomUUID(),bindingRev=p.members.find(m=>m.id===managerId).bindingRev
  const frame=encode({v:1,type:'request',auth:secret,instanceId,requestId:randomUUID(),
    commandId,projectId,workerEpoch,op:'task.command',payload:{v:2,type:'command',projectId,
      viewId,commandId,op:'inbox.submit',payload:{text:'连接关闭后只查回执',intent:'question',memberId:managerId,bindingRev}}})
  const client=net.createConnection(socket)
  try{
    await once(client,'connect')
    await new Promise((resolve,reject)=>client.write(frame,e=>e?reject(e):resolve()))
  }finally{client.destroy()}
  const receipt=await until(async()=>{
    const r=await call('receipt',projectId,commandId)
    return r.committed===true&&r
  },'commit after client disconnect')
  const task=await call('wait',projectId,receipt.taskId)
  assert.equal(task.phase,'answered')
  assert.equal(task.attempts.length,1)
  assert.deepEqual((await call('status')).projects[0].tasks.map(x=>x.taskId),[receipt.taskId])
  await call('restart',projectId)
  assert.deepEqual(await call('receipt',projectId,commandId),receipt)
  assert.deepEqual((await call('read',projectId,receipt.taskId)).attempts,task.attempts)
})

test('reservations survive index reload and exclude physical aliases across project roots',darwin,t=>{
  const dir=fs.mkdtempSync('/private/tmp/skylore-os06-reserve-')
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const roots=['项目 甲','项目 乙'].map(n=>path.join(dir,n))
  for(const root of roots)fs.mkdirSync(root,{mode:0o700})
  const target=path.join(roots[0],'原始 文件.txt')
  fs.writeFileSync(target,'不改变内容')
  fs.linkSync(target,path.join(roots[1],'硬链接.txt'))
  fs.symlinkSync(roots[0],path.join(roots[1],'别名'))
  const start=()=>new Supervisor({home:dir,instanceId:randomUUID(),fixture:true})
  let supervisor=start()
  const owners=roots.map(root=>({projectId:randomUUID(),root}))
  function reserve(i,file){
    const p=owners[i],m={id:randomUUID()}
    const keys=resources(p,m,null,{resources:scope({writes:[file]})})
    let response
    supervisor.send=(_,value)=>{response=value}
    supervisor.reserve(p,{}, {id:randomUUID(),keys})
    return response.ok
  }
  assert.equal(reserve(0,'原始 文件.txt'),true)
  supervisor=start()
  assert.equal(reserve(1,'硬链接.txt'),false)
  assert.equal(reserve(1,'别名/原始 文件.txt'),false)
  assert.equal(reserve(1,'别名'),false)
  assert.equal(reserve(1,'独立 文件.txt'),true)
  supervisor.release(owners[1],()=>true)
  assert.equal(reserve(1,'硬链接.txt'),false)
  supervisor.release(owners[0],()=>true)
  assert.equal(reserve(1,'硬链接.txt'),true)
  assert.equal(fs.readFileSync(target,'utf8'),'不改变内容')
})
