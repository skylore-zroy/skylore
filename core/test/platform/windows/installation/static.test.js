'use strict'
// Cross-host checks for the OS-05 Windows installation, source entry and
// Skill reference deliverables. They verify file contracts, encoding,
// preflight ordering, verify.ps1/test consistency and fail-closed client
// discovery on missing dependencies using real temporary files. They do not
// stand in for native Windows PowerShell execution.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const crypto=require('node:crypto')
const {createWindowsClients}=require('../../../../src/platform/windows/clients')

const coreDir=path.resolve(__dirname,'../../../../')
const repoRoot=path.resolve(coreDir,'..')
const windowsTests=path.join(coreDir,'test','platform','windows')
const read=(file)=>{try{return fs.readFileSync(file,'utf8')}catch{return null}}
const ascii=(text)=>/^[\x00-\x7f]*$/.test(text)
const sha256=(file)=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

test('OS-05 Windows source entry wrappers stay ASCII and preserve args, stdin and exit codes',()=>{
  const cmdPath=path.join(repoRoot,'skylore.cmd'),ps1Path=path.join(repoRoot,'skylore.ps1')
  const cmd=read(cmdPath),ps1=read(ps1Path)
  assert.ok(cmd&&ps1,'root skylore.cmd and skylore.ps1 must exist')
  assert.equal(ascii(cmd),true,'skylore.cmd must be ASCII')
  assert.equal(ascii(ps1),true,'skylore.ps1 must be ASCII')
  assert.equal(cmd.includes('\r\n'),true,'skylore.cmd must use CRLF')
  assert.equal(cmd.startsWith('@echo off\r\n'),true)
  assert.match(cmd,/where node\.exe >nul 2>nul/)
  assert.match(cmd,/node\.exe was not found in PATH/)
  assert.match(cmd,/exit \/b 127/)
  assert.match(cmd,/if not exist "%~dp0core\\l0\\cli\.mjs"/)
  assert.match(cmd,/node\.exe "%~dp0core\\l0\\cli\.mjs" %\*/)
  assert.match(cmd,/exit \/b %ERRORLEVEL%/)
  assert.equal(/cmd\s+\/c|powershell/i.test(cmd),false,'skylore.cmd must not wrap another shell')
  assert.match(ps1,/\$cli = Join-Path \$PSScriptRoot 'core\\l0\\cli\.mjs'/)
  assert.match(ps1,/Test-Path -LiteralPath \$cli -PathType Leaf/)
  assert.match(ps1,/Get-Command node\.exe -CommandType Application/)
  assert.match(ps1,/node\.exe was not found in PATH/)
  assert.match(ps1,/exit 127/)
  assert.match(ps1,/\$input \| & \$node \$cli @args/)
  assert.match(ps1,/& \$node \$cli @args/)
  assert.match(ps1,/\$MyInvocation\.ExpectingInput/)
  assert.match(ps1,/\$OutputEncoding = \$utf8/)
  assert.match(ps1,/\[Console\]::OutputEncoding = \$utf8/)
  assert.match(ps1,/\$code = \$LASTEXITCODE/)
  assert.match(ps1,/exit \$code/)
  assert.equal(/\b(?:Invoke-Expression|iex)\b/i.test(ps1),false)
  for(const text of [cmd,ps1]){
    assert.equal(/[A-Za-z]:\\/.test(text),false,'wrappers must not embed absolute paths')
    assert.equal(/USERPROFILE|LOCALAPPDATA/.test(text),false,'wrappers must derive paths from their own location')
  }
})

test('OS-05 installer and uninstaller keep encoding, preflight ordering and user-data boundaries',()=>{
  const installerPath=path.join(coreDir,'tools','windows','install-entry.ps1')
  const uninstallerPath=path.join(coreDir,'tools','windows','uninstall-entry.ps1')
  const installer=read(installerPath),uninstaller=read(uninstallerPath)
  assert.ok(installer&&uninstaller)
  assert.equal(ascii(installer),true,'installer must be ASCII for Windows PowerShell 5.1')
  assert.equal(ascii(uninstaller),true,'uninstaller must be ASCII for Windows PowerShell 5.1')
  for(const text of [installer,uninstaller]){
    assert.equal(/[\u2018\u2019\u201c\u201d\u2014]/.test(text),false)
    assert.equal(/Remove-Item\b/i.test(text),false,'must not use broad Remove-Item')
    assert.equal(/Stop-Process\b/i.test(text),false,'must not stop running instances')
    assert.equal(/\bsetx\b|\bNew-Service\b|\bschtasks\b|\breg add\b/i.test(text),false,'must not touch PATH, services or startup')
    assert.equal(/-Recurse\b/i.test(text),false,'must not delete recursively')
    // Unified UTF-8 output contract for redirected and interactive stdout/stderr.
    assert.match(text,/New-Object System\.Text\.UTF8Encoding\(\$false\)/)
    assert.match(text,/\[Console\]::OutputEncoding = \$utf8NoBom/)
    assert.match(text,/\$OutputEncoding = \$utf8NoBom/)
    assert.match(text,/function Write-Utf8Output/)
    assert.match(text,/function Write-Utf8Error/)
    assert.match(text,/\[Console\]::IsOutputRedirected/)
    assert.match(text,/\[Console\]::IsErrorRedirected/)
    assert.match(text,/\[Console\]::OpenStandardOutput\(\)/)
    assert.match(text,/\[Console\]::OpenStandardError\(\)/)
    assert.equal(/\[Console\]::(?:Out|Error)\.WriteLine\('Skylore (?:install|uninstall)/.test(text),false,
      'stdout/stderr must go through the UTF-8 helpers')
  }
  assert.match(installer,/Write-Utf8Output \(Join-Path \$InstallDir 'skylore-team\.cmd'\)/)
  assert.match(uninstaller,/Write-Utf8Output \(ConvertTo-Json -InputObject \$result -Depth 4 -Compress\)/)
  // Installer dependency and conflict preflight precede the first write.
  assert.match(installer,/missing core\/l0\/cli\.mjs/)
  assert.match(installer,/missing core\/skills\/skylore/)
  for(const [guard,resolved] of [["if (-not (Test-Path -LiteralPath $cliCandidate -PathType Leaf)) { Fail 'missing core/l0/cli.mjs' }",'Resolve-Path -LiteralPath $cliCandidate'],
    ["if (-not (Test-Path -LiteralPath $skillCandidate -PathType Container)) { Fail 'missing core/skills/skylore' }",'Resolve-Path -LiteralPath $skillCandidate']]){
    assert.ok(installer.includes(guard),'missing preflight guard: '+guard)
    assert.ok(installer.indexOf(guard)<installer.indexOf(resolved),'existence check must precede Resolve-Path: '+resolved)
  }
  assert.match(installer,/node\.exe was not found in PATH \(Node\.js >= 24 is required\)/)
  assert.match(installer,/Node\.js >= 24 is required, found/)
  const conflictGate=installer.indexOf('if ($conflicts.Count -gt 0)')
  assert.ok(conflictGate>0)
  for(const marker of ['[System.IO.File]::WriteAllBytes','[System.IO.Directory]::CreateDirectory($InstallDir)','New-Item -ItemType Junction']){
    const at=installer.indexOf(marker)
    assert.ok(at>conflictGate,marker+' must happen after the conflict preflight')
  }
  assert.match(installer,/New-Item -ItemType Junction -Path \$skillTarget -Target \$skillSource/)
  assert.match(installer,/kind = 'skylore-windows-install'/)
  assert.match(installer,/sha256 = \$_.Sha256/)
  assert.match(installer,/\$skillTargets\.Add\(\(Join-Path \$codexHome 'skills\\skylore'\)\)/)
  assert.match(installer,/if \(Test-Path -LiteralPath \$claudeDir -PathType Container\)/)
  assert.match(installer,/entries = @\(/)
  assert.match(installer,/skills = @\(\$skillRecords\)/)
  // Uninstaller verifies every recorded entry and junction before deleting.
  assert.match(uninstaller,/allowedNames = @\('skylore-team\.cmd', 'skylore-team\.mjs', 'skylore-team\.ps1'\)/)
  assert.match(uninstaller,/Get-Sha256Hex/)
  assert.match(uninstaller,/\$hash -ne \[string\]\$entry\.sha256/)
  assert.match(uninstaller,/\$current -ine \$expectedTarget/)
  assert.match(uninstaller,/entry was modified/)
  assert.match(uninstaller,/skill entry is no longer a junction/)
  assert.match(uninstaller,/skill junction points elsewhere/)
  const uninstallGate=uninstaller.indexOf('if ($conflicts.Count -gt 0)')
  assert.ok(uninstallGate>0)
  for(const marker of ['[System.IO.File]::Delete($target)','[System.IO.Directory]::Delete($target, $false)']){
    assert.ok(uninstaller.indexOf(marker)>uninstallGate,marker+' must happen after verification')
  }
  assert.match(uninstaller,/GetFileSystemEntries\(\$InstallDir\)\)\.Count -eq 0/)
  assert.match(uninstaller,/no install manifest at/)
})

test('OS-05 Windows Skill reference and docs cover entries, isolation and client probing',()=>{
  const refPath=path.join(coreDir,'skills','skylore','references','windows.md')
  const docPath=path.join(repoRoot,'docs','platform','OS-05-windows.md')
  const ref=read(refPath),doc=read(docPath)
  assert.ok(ref&&doc)
  for(const token of ['skylore.ps1','skylore.cmd','install-entry.ps1','uninstall-entry.ps1','skylore-team',
    '$ProjectId','--home','--fixture','--headless','$OutputEncoding','connections --details',
    '[Console]::OutputEncoding','UTF-8','findCLI','executable','spawnClient','cmd-shim','shell:false',
    'Windows PowerShell 5.1','原生 Windows 待实测']){
    assert.ok(ref.includes(token),'windows.md missing '+token)
  }
  for(const token of ['references/windows.md','skylore.ps1','skylore.cmd','core/test/platform/windows/installation',
    '原生 Windows 待实测','verify.ps1','install-entry.ps1','uninstall-entry.ps1','[Console]::OutputEncoding','UTF-8']){
    assert.ok(doc.includes(token),'OS-05-windows.md missing '+token)
  }
})

test('OS-05 native verify entry matches test files, titles, expected count and ASCII constraints',()=>{
  const verifyPath=path.join(repoRoot,'验证','OS-05-windows','verify.ps1')
  const verify=read(verifyPath)
  assert.ok(verify&&ascii(verify),'verify.ps1 must exist and stay ASCII')
  const block=(name)=>{
    const match=new RegExp('\\$'+name+'\\s*=\\s*@\\(([\\s\\S]*?)\\r?\\n\\)').exec(verify)
    assert.ok(match,name+' block missing')
    return [...match[1].matchAll(/'([^']+)'/g)].map(m=>m[1])
  }
  const files=block('requiredFiles'),required=block('requiredTests')
  const expected=Number((/\$expectedTests\s*=\s*(\d+)/.exec(verify)||[])[1])
  assert.ok(files.length>0&&required.length>0&&expected>0)
  const allTitles=[]
  for(const rel of files){
    const file=path.join(windowsTests,rel.replace(/\\/g,'/'))
    const text=read(file)
    assert.ok(text,'missing test file '+rel)
    const titles=[...text.matchAll(/^test\('([^']+)'/gm)].map(m=>m[1])
    allTitles.push(...titles)
    if(/const skip=process\.platform!=='win32'/.test(text)){
      const skipped=[...text.matchAll(/^test\('[^']+',\{skip\},/gm)].length
      assert.equal(skipped,titles.length,'every native-only test in '+rel+' must declare {skip}')
    }else{
      assert.equal(/^test\('[^']+',\{skip\},/m.test(text),false,rel+' must not skip tests')
    }
  }
  assert.equal(new Set(allTitles).size,allTitles.length,'test titles must be unique')
  assert.deepEqual([...required].sort(),[...allTitles].sort(),'requiredTests must list every test in requiredFiles')
  assert.equal(expected,allTitles.length,'expectedTests must match the number of tests in requiredFiles')
  assert.equal(files.length,5)
  for(const token of ['CHECKPOINT 1/4','CHECKPOINT 2/4','CHECKPOINT 3/4','CHECKPOINT 4/4 PASS','native Windows is required','exit $code']){
    assert.ok(verify.includes(token),'verify.ps1 missing '+token)
  }
  for(const wrapper of ['skylore.ps1','skylore.cmd']){
    assert.ok(verify.includes(wrapper),'verify.ps1 must check '+wrapper)
  }
})

test('OS-05 missing dependencies fail closed and Chinese/space discovery stays isolated',()=>{
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'skylore-os05-static-中文 空格-')))
  try{
    const bin=path.join(root,'bin');fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin,'broken.cmd'),'@echo off\r\n@node "%~dp0\\missing.js" %*\r\n')
    const fsImpl={
      statSync(file){
        try{return fs.statSync(file)}catch(e){throw e}
      },
      readFileSync(file,enc){return fs.readFileSync(file,enc)}
    }
    const clients=createWindowsClients({fsImpl,pathImpl:path,env:{PATH:bin},homedir:path.join(root,'home')})
    assert.equal(clients.executable(path.join(bin,'broken.cmd')),false,'missing target must not be callable')
    assert.equal(clients.findCLI('broken'),'')
    assert.equal(clients.findCLI('codex'),'')
    assert.throws(()=>clients.spawnClient(path.join(bin,'broken.cmd'),[],{}),{code:'CLIENT_UNSUPPORTED'})
    // Simulated Windows paths with Chinese/space segments and quoted PATH entries.
    const files=new Set(['D:\\用户 目录\\bin\\codex.exe','C:\\用户 目录\\.local\\bin\\claude.exe'])
    const fakeFs={
      statSync(file){
        if(files.has(file))return {isFile:()=>true,size:10}
        throw Object.assign(Error('ENOENT'),{code:'ENOENT'})
      },
      readFileSync(){throw Error('not read')}
    }
    const win=createWindowsClients({fsImpl:fakeFs,pathImpl:path.win32,
      env:{PATH:'"D:\\不存在 目录";"D:\\用户 目录\\bin"',USERPROFILE:'C:\\用户 目录'},homedir:'C:\\用户 目录'})
    assert.equal(win.findCLI('codex'),'D:\\用户 目录\\bin\\codex.exe')
    assert.equal(win.executable('D:\\用户 目录\\bin\\codex.exe'),true)
    const noPath=createWindowsClients({fsImpl:fakeFs,pathImpl:path.win32,
      env:{USERPROFILE:'C:\\用户 目录'},homedir:'C:\\用户 目录'})
    assert.equal(noPath.findCLI('claude'),'C:\\用户 目录\\.local\\bin\\claude.exe')
    assert.equal(noPath.findCLI('kimi'),'')
    const absent=createWindowsClients({fsImpl:fakeFs,pathImpl:path.win32,env:{},homedir:'C:\\空'})
    assert.equal(absent.findCLI('codex'),'')
  }finally{
    fs.rmSync(root,{recursive:true,force:true})
  }
})

test('OS-05 deliverable manifest matches current files without stale entries',()=>{
  const manifestPath=path.join(repoRoot,'验证','OS-05-windows','manifest.sha256')
  const text=read(manifestPath)
  assert.ok(text,'manifest.sha256 must exist')
  const entries=new Map()
  for(const line of text.split(/\r?\n/).filter(Boolean)){
    const match=/^([0-9a-f]{64})  (.+)$/.exec(line)
    assert.ok(match,'manifest line must be "sha256  path": '+line)
    entries.set(match[2],match[1])
  }
  const expected=[
    'skylore.cmd','skylore.ps1',
    'core/src/platform/windows/clients.js','core/src/platform/windows/index.js',
    'core/tools/windows/install-entry.ps1','core/tools/windows/uninstall-entry.ps1',
    'core/skills/skylore/references/windows.md',
    'core/test/platform/windows/clients/clients.test.js',
    'core/test/platform/windows/clients/install.test.js',
    'core/test/platform/windows/clients/native.test.js',
    'core/test/platform/windows/installation/static.test.js',
    'core/test/platform/windows/installation/native.test.js',
    'docs/platform/OS-05-windows.md',
    '验证/OS-05-windows/README.md','验证/OS-05-windows/verify.ps1'
  ]
  assert.deepEqual([...entries.keys()].sort(),[...expected].sort())
  for(const rel of expected){
    assert.equal(entries.get(rel),sha256(path.join(repoRoot,rel)),'manifest hash mismatch for '+rel)
  }
})
