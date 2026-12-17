'use strict'
// Static consistency checks for the OS-06 Windows verification entry and the
// delivered files. Runs on every host; no native Windows behavior is claimed.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const {createHash}=require('node:crypto')
const {timeout}=require('./support.cjs')
const dir=__dirname
const core=path.resolve(dir,'../../../..')
const repo=path.resolve(core,'..')
const verifyDir=path.join(repo,'验证','OS-06-windows')
const testFiles=fs.readdirSync(dir).filter(name=>name.endsWith('.test.js')).sort()
const helperFiles=['probe.cjs','stubborn-child.cjs','support.cjs']

function parseArray(text,name){
  const lines=text.split(/\r?\n/)
  const start=lines.findIndex(line=>line.trim()==='$'+name+' = @(')
  assert.ok(start>=0,'missing $'+name+' list in verify.ps1')
  const values=[]
  for(let i=start+1;i<lines.length;i++){
    if(lines[i].trim()===')')return values
    const match=lines[i].match(/^\s*'([^']+)',?\s*$/)
    if(match)values.push(match[1])
    else if(lines[i].trim())assert.fail('unexpected line in $'+name+': '+lines[i])
  }
  assert.fail('unterminated $'+name)
}

test('OS-06 Windows verification entry stays ASCII and lists every delivered test',{timeout},()=>{
  const verify=fs.readFileSync(path.join(verifyDir,'verify.ps1'),'utf8')
  assert.equal([...verify].every(ch=>ch.codePointAt(0)<128),true,'verify.ps1 must be ASCII only')
  const requiredFiles=parseArray(verify,'requiredFiles')
  const expectedFiles=[...testFiles,...helperFiles].sort()
  assert.deepEqual([...requiredFiles].sort(),expectedFiles)
  const requiredTests=parseArray(verify,'requiredTests')
  const titles=[]
  for(const name of testFiles){
    const source=fs.readFileSync(path.join(dir,name),'utf8')
    const re=/\btest\(\s*'([^']+)'/g
    let match
    while((match=re.exec(source)))titles.push(match[1])
  }
  assert.equal(new Set(titles).size,titles.length,'test titles must be unique')
  assert.deepEqual([...requiredTests].sort(),[...titles].sort())
  const expected=verify.match(/^\$expectedTests\s*=\s*(\d+)\s*$/m)
  assert.ok(expected,'verify.ps1 must declare $expectedTests')
  assert.equal(Number(expected[1]),titles.length)
  const expectedPass=verify.match(/^\$expectedPass\s*=\s*(\d+)\s*$/m)
  assert.ok(expectedPass,'verify.ps1 must declare $expectedPass')
  assert.equal(Number(expectedPass[1]),titles.length)
})

test('OS-06 deliverable manifest matches current files without stale entries',{timeout},()=>{
  const manifestFile=path.join(verifyDir,'manifest.sha256')
  assert.equal(fs.existsSync(manifestFile),true,'manifest missing')
  const rows=fs.readFileSync(manifestFile,'utf8').split(/\r?\n/).filter(Boolean).map(line=>{
    const match=line.match(/^([a-f0-9]{64})  (.+)$/)
    assert.ok(match,'malformed manifest line: '+line)
    return {hash:match[1],file:match[2]}
  })
  const delivered=fs.readdirSync(dir)
    .filter(name=>fs.statSync(path.join(dir,name)).isFile())
    .map(name=>'core/test/platform/windows/resilience/'+name)
  const expected=[...delivered,
    'docs/platform/OS-06-windows.md',
    '验证/OS-06-windows/README.md',
    '验证/OS-06-windows/verify.ps1',
    '验证/OS-06-windows/verify-macos.sh'].sort()
  assert.deepEqual(rows.map(row=>row.file).sort(),expected)
  assert.equal(new Set(rows.map(row=>row.file)).size,rows.length)
  for(const row of rows){
    const file=path.join(repo,...row.file.split('/'))
    assert.equal(fs.existsSync(file),true,'manifest file missing: '+row.file)
    const hash=createHash('sha256').update(fs.readFileSync(file)).digest('hex')
    assert.equal(hash,row.hash,'manifest hash mismatch: '+row.file)
  }
})
