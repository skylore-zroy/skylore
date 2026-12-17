'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {fs,path,runtime,createSimulatedAdapter,tempDir,makeHome,sid,FULL,setSimulatedAcl,makeSymlink,paths}=require('./support.cjs')
const {security}=runtime

function acl(overrides={}){
  return {
    protected:true,reparse:false,container:true,
    ownerSid:sid,
    rules:[{sid,type:'Allow',rights:FULL,inherited:false}],
    ...overrides
  }
}

test('verifyAcl accepts only protected full-control ACLs for user, SYSTEM and Administrators',()=>{
  assert.equal(security.verifyAcl(acl(),{userSid:sid,kind:'dir'}),true)
  assert.equal(security.verifyAcl(acl({
    rules:[
      {sid,type:'Allow',rights:FULL,inherited:false},
      {sid:'S-1-5-18',type:'Allow',rights:FULL,inherited:false},
      {sid:'S-1-5-32-544',type:'Allow',rights:FULL,inherited:false}
    ]
  }),{userSid:sid,kind:'file'}),true)
  assert.equal(security.verifyAcl(acl({ownerSid:'S-1-5-32-544'}),{userSid:sid,kind:'dir'}),true)

  const cases=[
    acl({protected:false}),
    acl({reparse:true}),
    acl({ownerSid:'S-1-5-18'}),
    acl({ownerSid:'S-1-5-21-9-9-9-9'}),
    acl({container:false}),
    acl({rules:[]}),
    acl({rules:[{sid,type:'Allow',rights:FULL,inherited:true}]}),
    acl({rules:[{sid,type:'Deny',rights:FULL,inherited:false}]}),
    acl({rules:[{sid:'S-1-1-0',type:'Allow',rights:FULL,inherited:false}]}),
    acl({rules:[{sid,type:'Allow',rights:FULL,inherited:false},{sid:'S-1-1-0',type:'Allow',rights:FULL,inherited:false}]}),
    acl({rules:[{sid,type:'Allow',rights:FULL-1,inherited:false}]}),
    acl({rules:[{sid,type:'Allow',rights:0,inherited:false}]})
  ]
  for(const value of cases)assert.throws(()=>security.verifyAcl(value,{userSid:sid,kind:'dir'}),{code:'UNSAFE_DIRECTORY'})
  assert.throws(()=>security.verifyAcl(acl(),{userSid:'bad'}),{code:'INVALID_USER_SID'})
})

test('privateDir creates hardened nested Chinese/space directories on Windows semantics',t=>{
  const {adapter}=createSimulatedAdapter()
  const base=tempDir(t)
  const target=path.join(base,'项目 甲','子 目录 乙')
  const resolved=security.privateDir(target,{adapter})
  assert.equal(security.stripExtended(fs.realpathSync.native(resolved)),resolved)
  assert.equal(fs.statSync(target).isDirectory(),true)
  for(const dir of [target,path.dirname(target)]){
    const acl=adapter.readAcl(dir)
    assert.equal(acl.protected,true,dir)
    assert.equal(acl.reparse,false,dir)
    assert.equal(acl.container,true,dir)
  }
  // Existing hardened directory is accepted unchanged.
  assert.equal(security.privateDir(target,{adapter}),resolved)
  assert.throws(()=>security.privateDir(path.join(base,'缺 失'),{create:false,adapter}),{code:'ENOENT'})
})

test('privateDir rejects loose, symlinked and non-directory targets without repairing them',t=>{
  const {adapter}=createSimulatedAdapter()
  const base=tempDir(t)
  const loose=path.join(base,'宽松')
  fs.mkdirSync(loose)
  setSimulatedAcl(adapter,loose,{protected:false})
  assert.throws(()=>security.privateDir(loose,{adapter}),{code:'UNSAFE_DIRECTORY'})
  assert.equal(adapter.readAcl(loose).protected,false)
  const real=path.join(base,'真实')
  fs.mkdirSync(real)
  security.harden(real,{adapter,kind:'dir'})
  const link=path.join(base,'链接')
  makeSymlink(adapter,real,link,{kind:'dir'})
  assert.throws(()=>security.privateDir(link,{adapter}),{code:'UNSAFE_DIRECTORY'})
  const file=path.join(base,'文件')
  fs.writeFileSync(file,'x',{mode:0o600})
  assert.throws(()=>security.privateDir(file,{adapter}),{code:'UNSAFE_DIRECTORY'})
  assert.throws(()=>security.privateDir('/tmp/x',{adapter:{platform:'darwin',fs,path,userSid:()=>sid}}),{code:'WINDOWS_REQUIRED'})
})

test('writeJSON and readJSON enforce private ACLs, hardlink count and corruption checks',t=>{
  const {adapter}=createSimulatedAdapter()
  const home=makeHome(t,adapter)
  const file=path.join(home,'runtime.json')
  security.writeJSON(file,{a:1,文本:'中文'},{adapter})
  assert.equal(adapter.readAcl(file).protected,true)
  assert.equal(adapter.readAcl(file).container,false)
  assert.deepEqual(fs.readdirSync(home).filter(x=>x.startsWith('.new-')),[])
  assert.deepEqual(security.readJSON(file,null,{adapter}),{a:1,文本:'中文'})
  assert.equal(security.readJSON(path.join(home,'missing.json'),'fallback',{adapter}),'fallback')
  assert.equal(security.regular(file,false,{adapter}),true)
  assert.equal(security.regular(path.join(home,'missing.json'),true,{adapter}),false)
  assert.throws(()=>security.regular(path.join(home,'missing.json'),false,{adapter}),{code:'UNSAFE_RUNTIME_FILE'})
  assert.throws(()=>security.regular(home,false,{adapter}),{code:'UNSAFE_RUNTIME_FILE'})
  assert.throws(()=>security.writeJSON(file,undefined,{adapter}),{code:'INVALID_JSON'})

  const corrupt=path.join(home,'corrupt.json')
  fs.writeFileSync(corrupt,'{bad',{mode:0o600})
  assert.throws(()=>security.readJSON(corrupt,null,{adapter}),{code:'CORRUPT_RUNTIME_FILE'})

  const loose=path.join(home,'loose.json')
  fs.writeFileSync(loose,'{}')
  setSimulatedAcl(adapter,loose,{protected:false})
  assert.throws(()=>security.readJSON(loose,null,{adapter}),{code:'UNSAFE_RUNTIME_FILE'})

  const link=path.join(home,'link.json')
  makeSymlink(adapter,file,link,{kind:'file'})
  assert.throws(()=>security.readJSON(link,null,{adapter}),{code:'UNSAFE_RUNTIME_FILE'})

  const linked=path.join(home,'linked.json')
  fs.writeFileSync(linked,'{}')
  fs.linkSync(linked,path.join(home,'linked-2.json'))
  assert.throws(()=>security.readJSON(linked,null,{adapter}),{code:'UNSAFE_RUNTIME_FILE'})

  assert.throws(()=>security.readJSON(file,null,{adapter,maxBytes:2}),{code:'CORRUPT_RUNTIME_FILE'})
  security.hardenFile(loose,{adapter})
  assert.equal(adapter.readAcl(loose).protected,true)
  const looseLink=path.join(home,'loose-link.json')
  makeSymlink(adapter,loose,looseLink,{kind:'file'})
  assert.throws(()=>security.hardenFile(looseLink,{adapter}),{code:'UNSAFE_FILE'})
})

test('simulated ACL model does not depend on POSIX process.getuid or mode bits',t=>{
  const saved=Object.getOwnPropertyDescriptor(process,'getuid')
  try{
    Object.defineProperty(process,'getuid',{value:undefined,configurable:true,writable:true})
    assert.equal(process.getuid,undefined)
    const {adapter}=createSimulatedAdapter()
    const home=makeHome(t,adapter)
    const file=path.join(home,'runtime.json')
    security.writeJSON(file,{ok:true,文本:'中文 空格'},{adapter})
    assert.deepEqual(security.readJSON(file,null,{adapter}),{ok:true,文本:'中文 空格'})
    assert.equal(adapter.readAcl(file).protected,true)
    setSimulatedAcl(adapter,file,{protected:false})
    assert.throws(()=>security.readJSON(file,null,{adapter}),{code:'UNSAFE_RUNTIME_FILE'})
    setSimulatedAcl(adapter,file,{protected:true})
    assert.equal(security.readJSON(file,null,{adapter}).ok,true)
  }finally{
    if(saved)Object.defineProperty(process,'getuid',saved)
    else delete process.getuid
  }
})
