'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const path=require('node:path')
const {runtime}=require('./support.cjs')
const {scripts,powershell,adapters,errors}=runtime

test('every PowerShell script is ASCII-only, literal-path safe and has no dynamic execution',()=>{
  const list=[
    ['hardenAcl',scripts.hardenAclScript()],
    ['readAcl',scripts.readAclScript()],
    ['userSid',scripts.userSidScript()],
    ['listProcesses',scripts.listProcessesScript()],
    ['processInfo',scripts.processInfoScript()]
  ]
  for(const [name,script] of list){
    assert.equal(powershell.asciiOnly(script),true,name)
    assert.doesNotMatch(script,/Invoke-Expression|\biex\b|\beval\b/i,name)
    assert.doesNotMatch(script,/\s-Path\s/i,name)
    assert.match(script,/ErrorActionPreference\s*=\s*'Stop'/,name)
    assert.match(script,/OutputEncoding/,name)
  }
  const acl=(scripts.hardenAclScript()+'\n'+scripts.readAclScript())
  assert.match(acl,/-LiteralPath \$target/)
  assert.match(scripts.hardenAclScript(),/SKYLORE_TARGET/)
  assert.match(scripts.hardenAclScript(),/SKYLORE_USER_SID/)
  assert.match(scripts.hardenAclScript(),/SetAccessRuleProtection\(\$true,\$false\)/)
  assert.match(scripts.hardenAclScript(),/RemoveAccessRuleSpecific/)
  assert.match(scripts.hardenAclScript(),/'S-1-5-18'/)
  assert.match(scripts.hardenAclScript(),/'S-1-5-32-544'/)
  assert.match(scripts.hardenAclScript(),/Set-Acl -LiteralPath/)
  assert.match(scripts.readAclScript(),/GetOwner/)
  assert.match(scripts.processInfoScript(),/Win32_Process/)
  assert.match(scripts.processInfoScript(),/ToFileTimeUtc/)
  assert.match(scripts.listProcessesScript(),/CreationDate/)
  assert.match(scripts.listProcessesScript(),/ParentProcessId/)
})

test('PowerShell runner resolves the absolute system binary and passes env values only',()=>{
  const calls=[]
  const fakeSpawn=(exe,args,options)=>{
    calls.push({exe,args,options})
    return {status:0,stdout:'ok\n',stderr:''}
  }
  const out=powershell.runPowerShell('Write-Output $env:SKYLORE_TARGET',{
    platform:'win32',spawn:fakeSpawn,
    env:{SKYLORE_TARGET:'C:\\Users\\测试 用户\\项目 甲\\文件.json'},
    baseEnv:{SystemRoot:'C:\\Windows',PATH:'C:\\Windows\\System32'}
  })
  assert.equal(out,'ok\n')
  assert.equal(calls.length,1)
  assert.equal(calls[0].exe,'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
  assert.deepEqual(calls[0].args.slice(0,6),['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand'])
  assert.equal(calls[0].args.length,7)
  assert.equal(Buffer.from(calls[0].args[6],'base64').toString('utf16le'),'Write-Output $env:SKYLORE_TARGET')
  assert.equal(calls[0].options.windowsHide,true)
  assert.equal(calls[0].options.encoding,'utf8')
  assert.equal(calls[0].options.input,undefined)
  assert.equal(calls[0].options.env.SKYLORE_TARGET,'C:\\Users\\测试 用户\\项目 甲\\文件.json')
  assert.equal(calls[0].options.env.SystemRoot,'C:\\Windows')
})

test('PowerShell runner rejects non-Windows hosts and non-ASCII scripts before spawning',()=>{
  let spawned=false
  const spawn=()=>{spawned=true;return {status:0,stdout:'',stderr:''}}
  assert.throws(()=>powershell.runPowerShell('x',{platform:'darwin',spawn}),{code:'WINDOWS_REQUIRED'})
  assert.throws(()=>powershell.runPowerShell('x 中文',{platform:'win32',spawn}),{code:'PS_SCRIPT_NOT_ASCII'})
  assert.equal(spawned,false)
})

test('PowerShell runner reports timeout, exit status and malformed JSON deterministically',()=>{
  const timeoutSpawn=()=>({error:Object.assign(new Error('timed out'),{code:'ETIMEDOUT'})})
  assert.throws(()=>powershell.runPowerShell('x',{platform:'win32',spawn:timeoutSpawn}),{code:'PS_TIMEOUT'})
  const failSpawn=()=>({status:1,stdout:'',stderr:'denied'})
  assert.throws(()=>powershell.runPowerShell('x',{platform:'win32',spawn:failSpawn}),{code:'PS_FAILED'})
  assert.throws(()=>powershell.runPowerShellJson('x',{platform:'win32',spawn:()=>({status:0,stdout:'',stderr:''})}),{code:'PS_EMPTY_OUTPUT'})
  assert.throws(()=>powershell.runPowerShellJson('x',{platform:'win32',spawn:()=>({status:0,stdout:'{bad',stderr:''})}),{code:'PS_BAD_JSON'})
  assert.deepEqual(powershell.runPowerShellJson('x',{platform:'win32',spawn:()=>({status:0,stdout:'{"ok":true}',stderr:''})}),{ok:true})
})

test('SID parsing and ACL/process normalisation reject malformed native output',()=>{
  assert.equal(adapters.parseSid('"主机\\用户","S-1-5-21-1-2-3-1001"\r\n'),'S-1-5-21-1-2-3-1001')
  assert.equal(adapters.parseSid('no sid here'),null)
  const acl=adapters.normalizeAcl({protected:true,reparse:false,container:true,ownerSid:'S-1-5-21-1-2-3-1001',rules:{sid:'S-1-5-21-1-2-3-1001',type:'Allow',rights:2032127,inherited:false}})
  assert.equal(acl.rules.length,1)
  assert.equal(acl.rules[0].rights,2032127)
  assert.equal(acl.protected,true)
  assert.throws(()=>adapters.normalizeAcl(null),{code:'PS_BAD_JSON'})
  assert.deepEqual(adapters.normalizeProcess({pid:42,parentPid:1,creationTime:12,name:'x'}),{pid:42,parentPid:1,creationTime:'12',name:'x'})
  assert.throws(()=>adapters.normalizeProcess({pid:'x',parentPid:1}),{code:'PS_BAD_JSON'})
  assert.throws(()=>adapters.assertWindows({platform:'darwin'}),{code:'WINDOWS_REQUIRED'})
})

test('system adapter spawns detached hidden without a shell',()=>{
  const calls=[]
  let errored=false,unrefCalled=false
  const fakeSpawn=(command,args,options)=>{
    calls.push({command,args,options})
    return {
      pid:1234,unref(){unrefCalled=true},
      on(event,handler){if(event==='error')errored=typeof handler==='function'}
    }
  }
  const adapter=adapters.createSystemAdapter({platform:'win32',spawn:fakeSpawn})
  const child=adapter.spawnDetached('C:\\Program Files\\nodejs\\node.exe',['--flag','中文 参数'],{
    cwd:'C:\\Users\\测试 用户\\项目 甲',
    env:{SKYLORE_HOME:'C:\\Users\\测试 用户\\.skylore\\l2-development'}
  })
  assert.equal(child.pid,1234)
  assert.equal(calls.length,1)
  assert.equal(calls[0].command,'C:\\Program Files\\nodejs\\node.exe')
  assert.deepEqual(calls[0].args,['--flag','中文 参数'])
  assert.equal(calls[0].options.detached,true)
  assert.equal(calls[0].options.windowsHide,true)
  assert.equal(calls[0].options.stdio,'ignore')
  assert.equal(calls[0].options.shell,false)
  assert.equal(calls[0].options.cwd,'C:\\Users\\测试 用户\\项目 甲')
  assert.equal(errored,true)
  adapter.spawnDetached('x',[],{})
  // spawnDetached itself does not unref; startBackground calls child.unref().
  assert.equal(unrefCalled,false)
  assert.throws(()=>adapter.spawnDetached('',[]),{code:'COMMAND_REQUIRED'})
  assert.throws(()=>adapter.spawnDetached('x',[1]),{code:'INVALID_ARGS'})
})

test('default adapter on a POSIX host fails closed with WINDOWS_REQUIRED',()=>{
  const adapter=adapters.defaultAdapter()
  assert.equal(adapter.platform,process.platform)
  if(process.platform!=='win32'){
    assert.throws(()=>adapter.userSid(),{code:'WINDOWS_REQUIRED'})
    assert.throws(()=>adapter.readAcl('/tmp'),{code:'WINDOWS_REQUIRED'})
    assert.throws(()=>runtime.security.privateDir('/tmp/skylore-never',{adapter}),{code:'WINDOWS_REQUIRED'})
  }
  assert.equal(errors.codeOf(Object.assign(new Error('x'),{code:'LOCKED'})),'LOCKED')
  assert.equal(errors.codeOf(new Error('plain')),'LOCAL_FAILURE')
  assert.equal(path.basename(runtime.implementation.id),'windows-native')
})
