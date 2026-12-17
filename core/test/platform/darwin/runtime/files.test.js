'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {Store}=require('../../../../src/store')
const memory=require('../../../../src/memory')
const {compact}=require('../../../../src/v2/mailbox')
const {scope,resources,overlaps,write}=require('../../../../src/v2/resources')
const {projectionDir,checkedFile,readChecked,publishProjection}=require('../../../../src/l0/state-files')
const {receive}=require('../../../../src/l2/file-mail')
function folder(t){
  const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'os02 中文 项目-')))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  return dir
}
test('projection rejects changed paths and preserves a human edit, including directory aliases',t=>{
  const root=folder(t),dir=projectionDir(root,'成员 甲'),file=path.join(dir,'计划.md')
  assert.equal(fs.statSync(dir).mode&0o077,0)
  publishProjection(file,'初版')
  const st=checkedFile(file)
  assert.equal(readChecked(file,st).toString(),'初版')
  fs.renameSync(file,file+'.bak')
  fs.writeFileSync(file,'手写内容')
  assert.throws(()=>readChecked(file,st),{code:'UNSAFE_FILE'})
  assert.throws(()=>publishProjection(file,'改写',st),{code:'WORKSPACE_CHANGED'})
  assert.deepEqual(fs.readdirSync(dir).sort(),['计划.md','计划.md.bak'])
  assert.equal(fs.readFileSync(file,'utf8'),'手写内容')
  fs.symlinkSync(dir,path.join(root,'别名'))
  assert.throws(()=>projectionDir(root,'别名'),{code:'UNSAFE_DIRECTORY'})
})
test('archive rebuild and pruning refuse linked memory files and leave the other copy intact',t=>{
  const root=folder(t),db=structuredClone(require('../../../fixtures/legacy-v1.json'))
  memory.mirror(root,db)
  const p=db.projects[0],file=path.join(root,'memory-v1',p.id,p.members[0].id,'current.md')
  const before=readChecked(file,checkedFile(file))
  const other=path.join(root,'外部 记录')
  fs.linkSync(file,other)
  p.name='新名称'
  assert.throws(()=>memory.mirror(root,db),{code:'UNSAFE_FILE'})
  assert.throws(()=>memory.mirror(root,{projects:[]}),{code:'UNSAFE_FILE'})
  assert.deepEqual(fs.readFileSync(other),before)
  assert.equal(fs.statSync(file).nlink,2)
})
test('file mail rejects linked and oversize letters without acknowledging the marker',t=>{
  const root=folder(t),member=projectionDir(root,'m'),box=projectionDir(member,'mailbox')
  const ctx={p:{id:'p',members:[{id:'m'}]},b:{projectId:'p'}}
  const dest=path.join(box,'来信 甲.md'),mark=dest+'.unread',outside=path.join(root,'other')
  fs.writeFileSync(mark,'待处理')
  fs.writeFileSync(outside,'原文')
  fs.symlinkSync(outside,dest)
  assert.throws(()=>receive(root,ctx),{code:'UNSAFE_FILE'})
  fs.unlinkSync(dest)
  fs.writeFileSync(dest,Buffer.alloc(80001))
  assert.throws(()=>receive(root,ctx),{code:'UNSAFE_FILE'})
  assert.equal(fs.readFileSync(mark,'utf8'),'待处理')
  assert.equal(fs.readFileSync(outside,'utf8'),'原文')
})
test('large mailbox payload is private, exact and cleaned up only under its original identity',t=>{
  const root=folder(t),box=path.join(root,'mailbox')
  const raw=JSON.stringify({records:[{tools:[{text:'字'.repeat(20000)}]}]})
  function create(){
    const options={prompt:raw}
    const done=compact(root,options,[{content:'header'},{content:raw}],{materials:{required:{}},s:{kind:'work'}})
    const {file,bytes}=JSON.parse(options.prompt.split('\n')[2]).mailbox
    assert.equal(path.dirname(file),box)
    assert.equal(fs.statSync(box).mode&0o077,0)
    assert.equal(bytes,Buffer.byteLength(raw))
    assert.equal(readChecked(file,checkedFile(file)).toString(),raw)
    return {file,done}
  }
  const first=create()
  first.done()
  assert.equal(fs.existsSync(first.file),false)
  const second=create()
  fs.renameSync(second.file,second.file+'.saved')
  fs.writeFileSync(second.file,'替代文件')
  second.done()
  assert.equal(fs.readFileSync(second.file,'utf8'),'替代文件')
})
test('store refuses a changed writer lock before committing and does not unlink a successor',t=>{
  const dir=folder(t),store=new Store(dir),lock=store.file+'.lock'
  const before=fs.readFileSync(store.file)
  assert.throws(()=>store.change(db=>{
    fs.renameSync(lock,lock+'.old')
    fs.writeFileSync(lock,'next writer',{mode:0o600})
    db.connections.push({id:'uncommitted'})
  }),/写锁已变化/)
  assert.equal(fs.readFileSync(lock,'utf8'),'next writer')
  assert.deepEqual(fs.readFileSync(store.file),before)
  assert.equal(fs.existsSync(store.journal),false)
})
test('a dangling checkpoint is never replaced with a new database during open or inspection',t=>{
  const root=folder(t),file=path.join(root,'team-v2.json')
  fs.symlinkSync('missing',file)
  assert.throws(()=>Store.inspect(root),{code:'UNSAFE_FILE'})
  assert.throws(()=>new Store(root),{code:'UNSAFE_FILE'})
  assert.equal(fs.readlinkSync(file),'missing')
  assert.deepEqual(fs.readdirSync(root),['team-v2.json'])
})
test('store rejects a linked checkpoint and a linked journal before replay or append',t=>{
  const root=folder(t),store=new Store(root)
  store.change(db=>db.connections.push({id:'one'}))
  for(const record of [store.file,store.journal]){
    const other=record+'.link'
    fs.linkSync(record,other)
    const before=fs.readFileSync(other)
    assert.throws(()=>Store.read(root),{code:'UNSAFE_FILE'})
    assert.throws(()=>store.change(db=>db.connections.push({id:'two'})),{code:'UNSAFE_FILE'})
    assert.deepEqual(fs.readFileSync(other),before)
    fs.unlinkSync(other)
  }
  assert.deepEqual(Store.read(root).connections,[{id:'one'}])
})
test('write reservations match aliases, future files, NFC and path boundaries with separate member keys',t=>{
  const root=folder(t),dir=path.join(root,'工作 目录')
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir,'a'),'x')
  fs.linkSync(path.join(dir,'a'),path.join(root,'硬链接'))
  fs.symlinkSync(dir,path.join(root,'别名'))
  fs.symlinkSync('工作 目录/未创建',path.join(root,'悬空'))
  function keys(name,mid,base){
    return resources({root:base,id:'p'},{id:mid},null,{resources:scope({writes:[name]})}).filter(write)
  }
  function match(a,b,base=root){
    const left=keys(a,'m1',base),right=keys(b,'m2',base)
    assert.ok(!left.concat(right).includes('workspace:unconfined'))
    return left.some(x=>right.some(y=>overlaps(x,y)))
  }
  for(const pair of [['工作 目录/a','硬链接'],['别名/a','工作 目录/a'],['工作 目录','别名/子目录/b'],
    ['工作 目录/未创建','悬空'],['É.txt','e\u0301.TXT']])assert.ok(match(...pair))
  assert.ok(match('É.txt','e\u0301.TXT',null))
  assert.ok(!match('工作 目录/a','工作 目录/ab'))
  assert.ok(!match('工作 目录','工作 目录2/a'))
})
test('the supervisor preserves a hard-link reservation across restart and releases only the owning project',t=>{
  const {Supervisor}=require('../../../../src/l0/supervisor')
  const home=folder(t),a=folder(t),b=folder(t)
  fs.writeFileSync(path.join(a,'共享文件'),'original')
  fs.linkSync(path.join(a,'共享文件'),path.join(b,'另一个 名称'))
  const start=()=>new Supervisor({home,fixture:true,instanceId:'os02'})
  let host=start()
  function reserve(root,mid,name){
    const keys=resources({root,id:mid},{id:mid},null,{resources:scope({writes:[name]})})
    let reply
    host.send=(_,msg)=>{reply=msg}
    host.reserve({projectId:mid},{},{id:mid+name,keys})
    return reply.ok
  }
  assert.ok(reserve(a,'a','共享文件'))
  host=start()
  assert.ok(!reserve(b,'b','另一个 名称'))
  assert.ok(reserve(b,'b','独立文件'))
  host.release({projectId:'b'},()=>true)
  assert.ok(!reserve(b,'b','另一个 名称'))
  host.release({projectId:'a'},()=>true)
  assert.ok(reserve(b,'b','另一个 名称'))
})
