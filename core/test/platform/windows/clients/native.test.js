'use strict'
// Native Windows checks for OS-05 client discovery and launch. Skipped (not
// replaced by simulation) on every other host.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {createWindowsClients}=require('../../../../src/platform/windows/clients')
const skip=process.platform!=='win32'
function withPath(env,value){
  const out={...env}
  for(const key of Object.keys(out))if(key.toLowerCase()==='path')delete out[key]
  out.PATH=value
  return out
}

function tempRoot(t){
  const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'skylore-os05-native-中文 空格-')))
  t.after(()=>{try{fs.rmSync(dir,{recursive:true,force:true})}catch{}})
  return dir
}
function npmShim(target){
  return [
    '@ECHO off','GOTO start',':find_dp0','SET dp0=%~dp0','EXIT /b',':start','SETLOCAL','CALL :find_dp0','',
    'IF EXIST "%dp0%\\node.exe" (','  SET "_prog=%dp0%\\node.exe"',') ELSE (','  SET "_prog=node"',
    '  SET PATHEXT=%PATHEXT:;.JS;=;%',')','',
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\'+target.replace(/\//g,'\\')+'" %*',''
  ].join('\r\n')
}
const writer=[
  "let input=''",
  "process.stdin.setEncoding('utf8')",
  "process.stdin.on('data',chunk=>{input+=chunk})",
  "process.stdin.on('end',()=>{",
  "  process.stdout.write(JSON.stringify({argv:process.argv.slice(2),cwd:process.cwd(),stdin:input,",
  "    badKeys:Object.keys(process.env).filter(k=>k.toLowerCase()==='path').length}))",
  '})'
].join('\n')

test('native Windows: discovery distinguishes PE programs, safe npm shims and other scripts',{skip},t=>{
  const root=tempRoot(t),bin=path.join(root,'bin')
  const pkgDir=path.join(bin,'node_modules','sample')
  fs.mkdirSync(pkgDir,{recursive:true})
  fs.writeFileSync(path.join(pkgDir,'cli.js'),writer)
  fs.writeFileSync(path.join(bin,'sample.cmd'),npmShim('node_modules/sample/cli.js'))
  fs.writeFileSync(path.join(bin,'unsafe.bat'),'@node "%~dp0\\x.js" %*\r\n')
  fs.writeFileSync(path.join(bin,'unsafe.ps1'),'Write-Output x\r\n')
  const env=withPath(process.env,bin+';'+(process.env.PATH||process.env.Path||''))
  const clients=createWindowsClients({pathImpl:path.win32,env})
  assert.equal(clients.findCLI('sample'),path.join(bin,'sample.cmd'))
  assert.equal(clients.executable(path.join(bin,'unsafe.bat')),false)
  assert.equal(clients.executable(path.join(bin,'unsafe.ps1')),false)
  assert.equal(clients.executable(process.execPath),true)
  const args=['中文 参数','&','|',';','%PATH%','"引号"','','two words']
  const child=clients.spawnClient(path.join(bin,'sample.cmd'),args,{
    cwd:root,env:{Path:path.join(root,'empty'),PATH:path.join(root,'empty'),SKYLORE_TEST:'原生 隔离'},
    stdio:['pipe','pipe','pipe'],windowsHide:true,group:true
  })
  child.stdin.end('Windows 标准输入 UTF-8 ✓')
  let out='',err=''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data',chunk=>{out+=chunk})
  child.stderr.on('data',chunk=>{err+=chunk})
  return new Promise((resolve,reject)=>{
    child.once('error',reject)
    child.once('close',status=>{
      try{
        assert.equal(status,0,err)
        const parsed=JSON.parse(out)
        assert.deepEqual(parsed.argv,args)
        assert.equal(parsed.cwd,root)
        assert.equal(parsed.stdin,'Windows 标准输入 UTF-8 ✓')
        assert.equal(parsed.badKeys,1)
        resolve()
      }catch(e){reject(e)}
    })
  })
})

test('native Windows: spawnClient launches a native PE child with exact argv, cwd, env and stdio',{skip},t=>{
  const root=tempRoot(t),cwd=path.join(root,'中文 项目')
  fs.mkdirSync(cwd)
  const script=path.join(root,'writer.js')
  fs.writeFileSync(script,writer)
  const env={PATH:path.dirname(process.execPath)+';'+path.join(process.env.SystemRoot||'C:\\Windows','System32'),
    SystemRoot:process.env.SystemRoot,SKYLORE_TEST:'native 隔离',SKYLORE_ABSENT:undefined}
  const clients=createWindowsClients({pathImpl:path.win32,env})
  assert.equal(clients.executable(process.execPath),true)
  assert.equal(clients.findCLI('node'),path.join(path.dirname(process.execPath),'node.exe'))
  const args=[script,'参数 一','& | ;','"引号"','']
  const child=clients.spawnClient(process.execPath,args,{
    cwd,env,stdio:['pipe','pipe','pipe'],windowsHide:true,group:true
  })
  assert.ok(child.pid>1&&child.exitCode===null)
  child.stdin.end('native stdin 中文')
  let out='',err=''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data',chunk=>{out+=chunk})
  child.stderr.on('data',chunk=>{err+=chunk})
  return new Promise((resolve,reject)=>{
    child.once('error',reject)
    child.once('close',status=>{
      try{
        assert.equal(status,0,err)
        const parsed=JSON.parse(out)
        assert.deepEqual(parsed.argv,args.slice(1))
        assert.equal(parsed.cwd,cwd)
        assert.equal(parsed.stdin,'native stdin 中文')
        assert.equal(parsed.badKeys,1)
        resolve()
      }catch(e){reject(e)}
    })
  })
})
