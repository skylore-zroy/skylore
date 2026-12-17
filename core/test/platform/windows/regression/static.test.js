'use strict'
// Static consistency checks for the OS-07 Windows verification entry, full
// chain tests, documentation and manifest. Runs on every host; no native
// Windows behavior is claimed.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const crypto=require('node:crypto')
const {timeout}=require('../resilience/support.cjs')
const dir=__dirname
const core=path.resolve(dir,'../../../..')
const repo=path.resolve(core,'..')
const verifyPath=path.join(repo,'verify-windows.ps1')
const verifyDir=path.join(repo,'验证','OS-07-windows')
const manifestPath=path.join(verifyDir,'manifest.sha256')
const regressionDir=path.join(core,'test','platform','windows','regression')
const resilienceDir=path.join(core,'test','platform','windows','resilience')
const read=file=>{try{return fs.readFileSync(file,'utf8')}catch{return null}}
const ascii=text=>/^[\x00-\x7f]*$/.test(text)
const sha256=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
function parseArray(text,name){
  const lines=text.split(/\r?\n/)
  const start=lines.findIndex(line=>line.trim()==='$'+name+' = @(')
  assert.ok(start>=0,'missing $'+name+' list in verify-windows.ps1')
  const values=[]
  for(let i=start+1;i<lines.length;i++){
    if(lines[i].trim()===')')return values
    const match=lines[i].match(/^\s*'([^']+)',?\s*$/)
    if(match)values.push(match[1])
    else if(lines[i].trim())assert.fail('unexpected line in $'+name+': '+lines[i])
  }
  assert.fail('unterminated $'+name)
}
function titlesOf(file){
  const text=read(file)
  assert.ok(text,'missing test file '+file)
  return [...text.matchAll(/\btest\(\s*'([^']+)'/g)].map(match=>match[1])
}

test('OS-07 Windows verification entry stays ASCII and lists every delivered test and required business steps',{timeout},()=>{
  const verify=read(verifyPath)
  assert.ok(verify,'verify-windows.ps1 must exist at platform-core root')
  assert.equal(ascii(verify),true,'verify-windows.ps1 must stay ASCII for Windows PowerShell 5.1')
  assert.equal(/[\u2018\u2019\u201c\u201d\u2014]/.test(verify),false)
  for(const token of ['NOT RUN: OS-07','CHECKPOINT 1/6','CHECKPOINT 2/6','CHECKPOINT 3/6',
    'CHECKPOINT 4/6','CHECKPOINT 5/6','CHECKPOINT 6/6','core\\tools\\test\\run.cjs',
    'SKYLORE_OS07_EVIDENCE','[REDACTED]','manifest.sha256','summary.json','on native Windows',
    'skipped=0','notRun=0','resilience','regression','verify-macos.sh',
    'verify-windows.ps1','docs/platform/OS-07-windows.md','skylore.cmd','skylore.ps1',
    'install-entry.ps1','uninstall-entry.ps1','platform.tsv']){
    assert.ok(verify.includes(token),'verify-windows.ps1 missing '+token)
  }
  assert.ok(verify.includes('[char]0x9A8C')&&verify.includes('[char]0x8BC1'),
    'Chinese evidence directory name must be constructed without non-ASCII source')
  assert.equal(/\bStop-Process\b|\btaskkill\b|Remove-Item\s+-Recurse/i.test(verify),false,
    'verify-windows.ps1 must not stop arbitrary processes or delete recursively')

  const resilienceFiles=parseArray(verify,'resilienceFiles')
  const regressionFiles=parseArray(verify,'regressionFiles')
  const requiredResilience=parseArray(verify,'requiredResilienceTests')
  const requiredRegression=parseArray(verify,'requiredRegressionTests')
  const deliveryFiles=parseArray(verify,'requiredDeliveryFiles')
  const resilienceOnDisk=fs.readdirSync(resilienceDir).filter(name=>fs.statSync(path.join(resilienceDir,name)).isFile()).sort()
  const regressionOnDisk=fs.readdirSync(regressionDir).filter(name=>fs.statSync(path.join(regressionDir,name)).isFile()).sort()
  assert.deepEqual([...resilienceFiles].sort(),resilienceOnDisk,'resilienceFiles must match delivered files')
  assert.deepEqual([...regressionFiles].sort(),regressionOnDisk,'regressionFiles must match delivered files')

  const resilienceTitles=resilienceOnDisk.filter(name=>name.endsWith('.test.js'))
    .flatMap(name=>titlesOf(path.join(resilienceDir,name)))
  const regressionTitles=regressionOnDisk.filter(name=>name.endsWith('.test.js'))
    .flatMap(name=>titlesOf(path.join(regressionDir,name)))
  assert.equal(new Set(resilienceTitles).size,resilienceTitles.length)
  assert.equal(new Set(regressionTitles).size,regressionTitles.length)
  assert.deepEqual([...requiredResilience].sort(),[...resilienceTitles].sort())
  assert.deepEqual([...requiredRegression].sort(),[...regressionTitles].sort())
  assert.equal(requiredResilience.length,18)
  assert.equal(requiredRegression.length,5)

  assert.ok(deliveryFiles.length>0)
  for(const relative of deliveryFiles){
    assert.equal(fs.existsSync(path.join(repo,...relative.split('/'))),true,
      'requiredDeliveryFiles entry missing: '+relative)
  }
  for(const must of ['verify-windows.ps1','docs/platform/OS-07-windows.md','skylore.ps1','skylore.cmd',
    'core/l0/cli.mjs','core/tools/test/run.cjs','core/tools/test/platform.tsv',
    'core/tools/windows/install-entry.ps1','core/tools/windows/uninstall-entry.ps1',
    'core/src/platform/windows/index.js','core/test/platform/windows/installation/native.test.js',
    'core/test/platform/windows/runtime/native.test.js']){
    assert.ok(deliveryFiles.includes(must),'requiredDeliveryFiles omits '+must)
  }
  assert.equal(deliveryFiles.some(name=>name.includes('regression/')),false,
    'regression files are checked from their declared directory list')
})

test('OS-07 full-chain tests isolate temporary installs, Chinese paths and owned process cleanup',{timeout},()=>{
  const chain=read(path.join(dir,'chain.test.js'))
  const native=read(path.join(dir,'native.test.js'))
  const support=read(path.join(dir,'support.cjs'))
  const probe=read(path.join(dir,'probe.cjs'))
  const verify=read(verifyPath)
  for(const text of [chain,native,support,probe]){
    assert.ok(text)
  }
  const combined=[chain,native,support,probe,verify].join('\n')
  assert.equal(/\bStop-Process\b|\btaskkill\b/i.test(combined),false,
    'verification must not stop arbitrary processes')
  assert.equal(/process\.kill\([^)]*,\s*['"](?:SIGKILL|SIGTERM|SIGINT)['"]/.test(combined),false,
    'no forced process kill is used; own daemons are stopped through quit')
  assert.equal(/exec\(['"][^'"]*(?:taskkill|killall)[^'"]*['"]/.test(combined),false)

  assert.equal(/const skip=process\.platform!=='win32'/.test(native),true,
    'native full-chain test must declare a win32-only skip')
  for(const token of ['install-entry.ps1','uninstall-entry.ps1','skylore-team.cmd','skylore-team.ps1',
    '--home','--fixture','--headless','connections','--details','open','task','wait','restart',
    'receipt','quit','delivery_ready','NOT_FOUND','STALE_INSTANCE','NOT_AUTHORIZED',
    'skylore-windows-install','review','revise','rework','unrelatedProcessPreserved',
    'userDataPreserved','autoCleanup:false','removeJunction','sameStart','writeSummary']){
    assert.ok(native.includes(token),'native.test.js missing '+token)
  }
  for(const token of ['skylore-os07-','独立 后台','中文 项目 & 甲','用户 主目录','安装 目录',
    '--home','--fixture','--headless','SKYLORE_HOME','TEMP','writeSummary']){
    assert.ok(support.includes(token)||native.includes(token)||chain.includes(token),
      'full-chain support missing '+token)
  }
  for(const token of ['enableProbe','concurrent starts','delivery_ready','revise','NOT_FOUND',
    'restart','quit','writeSummary','continuationMatched']){
    assert.ok(chain.includes(token),'chain.test.js missing '+token)
  }
  for(const token of ['worker-guard.js','SKYLORE_OS07_ROOT','SKYLORE_OS07_HOME','skylore-os07-',
    'revise','rework','continuation','completedResult','feedback']){
    assert.ok(probe.includes(token),'probe.cjs missing '+token)
  }
  assert.equal(/skylore-os07-/.test(verify)||verify.includes('skylore-os07-'),true)
  assert.equal(/\[System\.IO\.Directory\]::Delete\(\$outputFull,\s*\$true\)/.test(verify),true,
    'only the recorded catalog output directory may be removed')
})

test('OS-07 deliverable manifest matches current files without stale entries',{timeout},()=>{
  const text=read(manifestPath)
  assert.ok(text,'manifest.sha256 must exist')
  const entries=new Map()
  for(const line of text.split(/\r?\n/).filter(Boolean)){
    const match=/^([0-9a-f]{64})  (.+)$/.exec(line)
    assert.ok(match,'malformed manifest line: '+line)
    entries.set(match[2],match[1])
  }
  const regressionFiles=fs.readdirSync(regressionDir).filter(name=>fs.statSync(path.join(regressionDir,name)).isFile())
  const expected=[
    'verify-windows.ps1',
    'docs/platform/OS-07-windows.md',
    '验证/OS-07-windows/README.md',
    '验证/OS-07-windows/verify-macos.sh',
    ...regressionFiles.map(name=>'core/test/platform/windows/regression/'+name)
  ].sort()
  assert.deepEqual([...entries.keys()].sort(),expected)
  assert.equal(new Set(entries.keys()).size,entries.size)
  for(const relative of expected){
    const file=path.join(repo,...relative.split('/'))
    assert.equal(fs.existsSync(file),true,'manifest file missing: '+relative)
    assert.equal(sha256(file),entries.get(relative),'manifest hash mismatch for '+relative)
  }
  for(const required of ['verify-windows.ps1','docs/platform/OS-07-windows.md',
    '验证/OS-07-windows/README.md','验证/OS-07-windows/verify-macos.sh',
    'core/test/platform/windows/regression/chain.test.js',
    'core/test/platform/windows/regression/native.test.js',
    'core/test/platform/windows/regression/static.test.js',
    'core/test/platform/windows/regression/support.cjs',
    'core/test/platform/windows/regression/probe.cjs']){
    assert.ok(entries.has(required),'manifest missing '+required)
  }
})
