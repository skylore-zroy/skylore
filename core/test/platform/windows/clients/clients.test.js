'use strict'
// Simulated/static Windows OS-05 client tests. They run on any host with a real
// temporary filesystem and real Node child processes, but use injected host
// paths to stand in for Windows paths. Native Windows checks live in
// native.test.js and are skipped elsewhere.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {once}=require('node:events')
const {createWindowsClients}=require('../../../../src/platform/windows/clients')

function tempRoot(t){
  const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'skylore-os05-win-')))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  return dir
}
function npmShim(target){
  return [
    '@ECHO off',
    'GOTO start',
    ':find_dp0',
    'SET dp0=%~dp0',
    'EXIT /b',
    ':start',
    'SETLOCAL',
    'CALL :find_dp0',
    '',
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ') ELSE (',
    '  SET "_prog=node"',
    '  SET PATHEXT=%PATHEXT:;.JS;=;%',
    ')',
    '',
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\'+target.replace(/\//g,'\\')+'" %*',
    ''
  ].join('\r\n')
}
function captureChild(){
  return {pid:4242,exitCode:null,signalCode:null}
}
function writerScript(){
  return [
    "let input=''",
    "process.stdin.setEncoding('utf8')",
    "process.stdin.on('data',chunk=>{input+=chunk})",
    "process.stdin.on('end',()=>{",
    "  const out={argv:process.argv.slice(2),cwd:process.cwd(),stdin:input,",
    "    pathKeys:Object.keys(process.env).filter(k=>k.toLowerCase()==='path'),",
    "    path:process.env.Path!==undefined?process.env.Path:process.env.PATH,",
    "    marker:process.env.SKYLORE_TEST_MARKER}",
    "  process.stdout.write(JSON.stringify(out))",
    '})'
  ].join('\n')
}
function readChild(child){
  return new Promise((resolve,reject)=>{
    let out='',err=''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data',chunk=>{out+=chunk})
    child.stderr.on('data',chunk=>{err+=chunk})
    child.once('error',reject)
    child.once('close',code=>resolve({code,out,err}))
  })
}

test('Windows entry flat-exports OS-03 contract and three client methods without this binding',()=>{
  const entry=require('../../../../src/platform/windows')
  for(const method of ['defaultHome','privateDir','ownedDirectory','checkedFile','protectFile','syncDir',
    'exclusively','launch','listen','validateEndpoint','connect','isGone','trackChild','terminate',
    'findCLI','executable','spawnClient']){
    assert.equal(typeof entry[method],'function',method)
  }
  const {findCLI,executable}=entry
  assert.equal(findCLI('skylore-no-such-client-os05'),'')
  assert.equal(executable('relative-client'),false)
  assert.ok(entry.implementation&&entry.implementation.platform==='win32')
  assert.throws(()=>entry.spawnClient('skylore-no-such-client-os05',[],{}),{code:'CLIENT_UNSUPPORTED'})
})

test('Windows native executables are callable while unsafe command scripts are skipped',t=>{
  const root=tempRoot(t),bin=path.join(root,'bin')
  fs.mkdirSync(bin)
  for(const name of ['tool.exe','legacy.com','plain.cmd','plain.bat','plain.ps1'])fs.writeFileSync(path.join(bin,name),'')
  fs.mkdirSync(path.join(bin,'folder.exe'))
  const clients=createWindowsClients({pathImpl:path,env:{PATH:bin}})
  assert.equal(clients.executable(path.join(bin,'tool.exe')),true)
  assert.equal(clients.executable(path.join(bin,'legacy.com')),true)
  assert.equal(clients.executable(path.join(bin,'plain.cmd')),false)
  assert.equal(clients.executable(path.join(bin,'plain.bat')),false)
  assert.equal(clients.executable(path.join(bin,'plain.ps1')),false)
  assert.equal(clients.executable(path.join(bin,'folder.exe')),false)
  assert.equal(clients.executable('tool.exe'),false)
  assert.equal(clients.findCLI('tool'),path.join(bin,'tool.exe'))
  assert.equal(clients.findCLI('legacy'),path.join(bin,'legacy.com'))
  assert.equal(clients.findCLI('plain'),'')
  assert.equal(clients.findCLI('../tool'),'')
})

test('simulated Windows PATH parsing handles quotes, env expansion and native-first candidates',()=>{
  const files=new Set()
  const dirs=new Set()
  const fakeFs={
    statSync(file){
      if(files.has(file))return {isFile:()=>true,size:10}
      if(dirs.has(file))return {isFile:()=>false}
      throw Object.assign(Error('ENOENT'),{code:'ENOENT'})
    },
    readFileSync(){throw Error('not read')}
  }
  const env={
    PATH:'relative;%TOOLS%;"D:\\Two Words";C:\\Missing',
    TOOLS:'C:\\Tools',
    USERPROFILE:'C:\\Users\\测试 用户',
    SystemRoot:'C:\\Windows'
  }
  const codex='C:\\Tools\\codex.exe'
  files.add(codex)
  dirs.add('C:\\Tools\\codex.com')
  files.add('D:\\Two Words\\codex.cmd') // not a safe shim, must be skipped
  const clients=createWindowsClients({fsImpl:fakeFs,pathImpl:path.win32,env,homedir:'C:\\Users\\测试 用户'})
  assert.equal(clients.findCLI('codex'),codex)
  assert.equal(clients.executable(codex),true)
  assert.equal(clients.executable('C:\\Tools\\codex.com'),false)
  assert.equal(clients.executable('C:\\Users\\测试 用户\\AppData\\Roaming\\npm\\codex.exe'),false)
  const homeExe='C:\\Users\\测试 用户\\.local\\bin\\claude.exe'
  files.add(homeExe)
  env.PATH='relative'
  assert.equal(clients.findCLI('claude'),homeExe)
  const kimi='C:\\Users\\测试 用户\\.kimi\\bin\\kimi.exe'
  files.add(kimi)
  assert.equal(clients.findCLI('kimi'),kimi)
})

test('recognised npm command shims dispatch to node with exact argv and reject unsafe shapes',async t=>{
  const root=tempRoot(t),bin=path.join(root,'bin'),pkg=path.join(bin,'node_modules','pkg','bin')
  const cwd=path.join(root,'中文 项目'),script=path.join(pkg,'tool.js')
  fs.mkdirSync(pkg,{recursive:true})
  fs.mkdirSync(cwd)
  fs.writeFileSync(script,writerScript())
  fs.writeFileSync(path.join(bin,'tool.cmd'),npmShim('node_modules/pkg/bin/tool.js'))
  // Unsafe command scripts must not be listed or executed.
  fs.writeFileSync(path.join(bin,'escape.cmd'),npmShim('../escape.js'))
  fs.writeFileSync(path.join(bin,'multi.cmd'),npmShim('node_modules/pkg/bin/tool.js')+'echo extra\r\n')
  fs.writeFileSync(path.join(bin,'extra.cmd'),'@node "%~dp0\\node_modules\\pkg\\bin\\tool.js" %* & calc\r\n')
  fs.writeFileSync(path.join(bin,'bat.bat'),'@node "%~dp0\\node_modules\\pkg\\bin\\tool.js" %*\r\n')
  fs.writeFileSync(path.join(bin,'script.ps1'),'Write-Output hi\r\n')
  const env={Path:path.join(root,'empty'),SKYLORE_TEST_MARKER:'原样 传递'}
  fs.mkdirSync(path.join(root,'empty'))
  const clients=createWindowsClients({pathImpl:path,env,homedir:path.join(root,'home'),execPath:process.execPath})
  assert.equal(clients.executable(path.join(bin,'tool.cmd')),true)
  for(const name of ['escape.cmd','multi.cmd','extra.cmd','bat.bat','script.ps1'])
    assert.equal(clients.executable(path.join(bin,name)),false,name)
  assert.equal(clients.findCLI('escape'),'')
  const args=['中文 参数','&','|',';','"quotes"','',"$(echo nope)",'--flag=a b']
  const child=clients.spawnClient(path.join(bin,'tool.cmd'),args,{
    cwd,env,stdio:['pipe','pipe','pipe'],windowsHide:true,group:true
  })
  assert.ok(child.pid>1)
  child.stdin.end('标准输入 UTF-8 ✓\n第二行')
  const result=await readChild(child)
  assert.equal(result.code,0,result.err)
  const out=JSON.parse(result.out)
  assert.deepEqual(out.argv,args)
  assert.equal(out.cwd,cwd)
  assert.equal(out.stdin,'标准输入 UTF-8 ✓\n第二行')
  assert.equal(out.marker,'原样 传递')
  assert.equal(out.pathKeys.length,1)
  assert.equal(out.pathKeys[0].toLowerCase(),'path')
  const parts=out.path.split(path.delimiter)
  assert.equal(parts[0],bin)
  assert.ok(parts.includes(path.join(root,'empty')))
  assert.ok(!Object.hasOwn(process.env,'SKYLORE_TEST_MARKER')||out.marker==='原样 传递')
})

test('spawnClient preserves spawn options, forces shell:false and ignores group on Windows',t=>{
  const root=tempRoot(t),bin=path.join(root,'bin')
  fs.mkdirSync(path.join(bin,'node_modules','pkg'),{recursive:true})
  fs.writeFileSync(path.join(bin,'tool.exe'),'')
  fs.writeFileSync(path.join(bin,'node_modules','pkg','cli.js'),'')
  fs.writeFileSync(path.join(bin,'tool.cmd'),npmShim('node_modules/pkg/cli.js'))
  const calls=[]
  const clients=createWindowsClients({
    pathImpl:path,env:{PATH:path.join(root,'empty')},
    spawnImpl:(command,argv,options)=>{calls.push({command,argv,options});return captureChild()}
  })
  const env={Path:'C:\\existing',SKYLORE_ISOLATED:'yes'}
  const result=clients.spawnClient(path.join(bin,'tool.exe'),['a','b'],{
    cwd:root,env,stdio:'pipe',shell:true,windowsHide:true,group:true
  })
  assert.deepEqual(result,captureChild())
  assert.equal(calls[0].command,path.join(bin,'tool.exe'))
  assert.deepEqual(calls[0].argv,['a','b'])
  assert.equal(calls[0].options.shell,false)
  assert.equal(calls[0].options.cwd,root)
  assert.equal(calls[0].options.stdio,'pipe')
  assert.equal(calls[0].options.windowsHide,true)
  assert.equal(calls[0].options.group,undefined)
  assert.equal(calls[0].options.detached,undefined)
  assert.equal(calls[0].options.env.SKYLORE_ISOLATED,'yes')
  assert.equal(calls[0].options.env.pathKeys,undefined)
  assert.equal(Object.keys(calls[0].options.env).filter(k=>k.toLowerCase()==='path').length,1)
  const shim=clients.spawnClient(path.join(bin,'tool.cmd'),['x'],{cwd:root,env,stdio:'pipe'})
  assert.deepEqual(shim,captureChild())
  assert.equal(calls[1].command,process.execPath)
  assert.deepEqual(calls[1].argv,[path.join(bin,'node_modules','pkg','cli.js'),'x'])
  assert.equal(calls[1].options.shell,false)
  assert.equal(calls[1].options.windowsHide,true)
  // A local node.exe next to the shim takes precedence like cmd-shim does.
  fs.writeFileSync(path.join(bin,'node.exe'),'')
  clients.spawnClient(path.join(bin,'tool.cmd'),[],{env,stdio:'pipe',windowsHide:false})
  assert.equal(calls[2].command,path.join(bin,'node.exe'))
  assert.equal(calls[2].options.windowsHide,false)
  assert.throws(()=>clients.spawnClient(path.join(bin,'tool.exe'),[1],{env}),{code:'INVALID_ARGS'})
  assert.throws(()=>clients.spawnClient(path.join(bin,'tool.exe'),[],null),{code:'INVALID_OPTIONS'})
  assert.throws(()=>clients.spawnClient(path.join(bin,'missing.exe'),[],{}),{code:'CLIENT_UNSUPPORTED'})
})

test('native PE dispatch runs a real isolated child with unmodified argv, cwd, env and stdio',async t=>{
  const root=tempRoot(t),bin=path.join(root,'bin'),cwd=path.join(root,'中文 项目')
  fs.mkdirSync(bin)
  fs.mkdirSync(cwd)
  const exe=process.platform==='win32'?process.execPath:path.join(bin,'node.exe')
  if(process.platform!=='win32')fs.symlinkSync(process.execPath,exe)
  const script=path.join(root,'writer.js')
  fs.writeFileSync(script,writerScript())
  const env={PATH:path.join(root,'empty'),SKYLORE_TEST_MARKER:'native 隔离'}
  fs.mkdirSync(path.join(root,'empty'))
  const clients=createWindowsClients({pathImpl:path,env,homedir:path.join(root,'home')})
  assert.equal(clients.executable(exe),true)
  const args=[script,'参数 一','& | ;','"引号"','']
  const child=clients.spawnClient(exe,args,{cwd,env,stdio:['pipe','pipe','pipe'],windowsHide:true,group:true})
  assert.ok(child.pid>1&&child.exitCode===null)
  child.stdin.end('native stdin 中文')
  const result=await readChild(child)
  assert.equal(result.code,0,result.err)
  const out=JSON.parse(result.out)
  assert.deepEqual(out.argv,args.slice(1))
  assert.equal(out.cwd,cwd)
  assert.equal(out.stdin,'native stdin 中文')
  assert.equal(out.marker,'native 隔离')
  assert.equal(out.pathKeys.length,1)
  assert.equal(out.pathKeys[0].toLowerCase(),'path')
  assert.equal(out.path.split(path.delimiter)[0],path.dirname(exe))
})
