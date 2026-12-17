'use strict'
// Optional offline comparison with the retained OS-01 and OS-06 evidence.
// The portable test entry itself never needs earlier runs to be on disk.
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const {createHash}=require('node:crypto')
const {inventory,compare,select,counts,key}=require('./catalog.cjs')
const root=path.resolve(__dirname,'../..'),archive=path.resolve(root,'../验证')
const name=process.argv[2]
if(!/^check\.[a-zA-Z0-9]{6}$/.test(name))throw Error('Usage: node tools/test/compare.cjs check.XXXXXX')
const here=path.join(archive,'OS-07-macos',name)
const os01=path.join(archive,'OS-01'),os06=path.join(archive,'OS-06-macos/check.Y6Jyki')
const lines=(dir,file)=>fs.readFileSync(path.join(dir,file),'utf8').trimEnd().split(/\r?\n/)
const summary=JSON.parse(fs.readFileSync(path.join(here,'summary.json'),'utf8'))
assert.equal(summary.mode,'macos')
assert.equal(summary.host,'darwin')
assert.deepEqual(summary.issues,[])
const batches=['legacy','platform','darwin','windows']
const events=batches.flatMap(b=>lines(here,b+'.jsonl').map(line=>JSON.parse(line)))
const rows=inventory()
// These suites run separately in verify-windows.ps1. Check their exact files
// and case assignments without adding them to an earlier macOS run's results.
const suites={
  resilience:{simulation:2,files:1,transport:2,recovery:6,cooperation:3,native:2,static:2},
  regression:{chain:1,native:1,static:3}
}
const ps=fs.readFileSync(path.resolve(root,'../verify-windows.ps1'),'utf8')
function declared(variable){
  const parts=ps.split('$'+variable+' = @(')
  assert.equal(parts.length,2,'Expected exactly one declaration of '+variable)
  const block=parts[1].split(/\r?\n\)/)[0]
  return [...block.matchAll(/^\s*'([^']+)',?\s*$/gm)].map(m=>m[1])
}
const registered=new Set(rows.map(r=>r.file)),direct=[],bySuite={}
for(const [suite,spec] of Object.entries(suites)){
  const names=Object.keys(spec).map(n=>n+'.test.js')
  assert.deepEqual(declared(suite+'Files').filter(n=>n.endsWith('.test.js')),names,suite+' file list')
  const required=declared('required'+suite[0].toUpperCase()+suite.slice(1)+'Tests')
  assert.equal(new Set(required).size,required.length,suite+' duplicate title')
  let offset=0
  for(const [stem,count] of Object.entries(spec)){
    const file='test/platform/windows/'+suite+'/'+stem+'.test.js'
    assert.ok(!registered.has(file),'Duplicate catalog and direct suite: '+file)
    const source=fs.readFileSync(path.join(root,file),'utf8')
    const titles=[...source.matchAll(/^\s*test\s*\(\s*(['"])(.+?)\1\s*,/gm)].map(m=>m[2])
    assert.equal(titles.length,count,file)
    assert.deepEqual(titles,required.slice(offset,offset+count),file+' case assignments')
    direct.push(...titles.map(name=>({file,name})))
    offset+=count
  }
  assert.equal(offset,required.length,suite+' case count')
  bySuite[suite]=offset
}
const all=[...rows,...direct]
assert.equal(new Set(all.map(key)).size,all.length,'Duplicate file and test name')
const files=fs.readdirSync(path.join(root,'test'),{recursive:true})
  .filter(f=>f.endsWith('.test.js')).map(f=>'test/'+f.split(path.sep).join('/')).sort()
assert.deepEqual([...new Set(all.map(r=>r.file))].sort(),files,'Update the catalog for changed test files')
const {results,errors}=compare(rows,select(rows,'macos','darwin'),events)
assert.deepEqual(errors,[])
assert.deepEqual(counts(results),summary.inventory)
const baseline=results.filter(r=>r.id)
const normalized=lines(os01,'compare.ZYAaCO/base.tap').filter(l=>/^(not )?ok \d+ - /.test(l))
assert.deepEqual(normalized,baseline.map(r=>'ok '+r.id+' - '+r.name+(r.baseline==='skipped'?' # SKIP':'')))
assert.equal(counts(baseline).passed,158)
const read=results.filter(r=>r.file==='test/platform/contract/read.test.js')
assert.deepEqual(lines(os01,'read.nUcGXz/base.tests'),read.map((r,i)=>'ok '+(i+1)+' - '+r.name))
assert.equal(counts(read).passed,3)

const groups={
  'current-runtime':['common/lifecycle','darwin/resilience/crash','darwin/resilience/transport'],
  'current-scheduling':['common/scheduling'],clients:['clients/client'],dock:['darwin/resilience/dock']
}
const tests=Object.entries(groups).flatMap(([batch,sources])=>{
  const allowed=new Set(sources.map(s=>'test/platform/'+s+'.test.js'))
  return lines(os06,batch+'.tests').map(line=>{
    const title=line.replace(/^ok \d+ - /,'')
    const matches=results.filter(r=>allowed.has(r.file)&&r.name===title&&r.outcome==='passed')
    assert.equal(matches.length,1,batch+' '+title)
    return key(matches[0])
  })
})
assert.equal(tests.length,21)
assert.equal(new Set(tests).size,21)
const observed=['current-runtime','current-scheduling'].flatMap(b=>lines(os06,b+'.observed'))
const current=batches.flatMap(b=>lines(here,b+'.tap'))
assert.equal(observed.length,8)
for(const line of observed)assert.equal(current.filter(s=>s===line).length,1,line)
assert.ok(current.includes('# 60 s idle elapsed with 20 rounds of local queries'))
function fingerprints(file){
  const checks=lines(os06,file)
  for(const line of checks){
    const [hash,source]=line.split('  ')
    const resolved=path.resolve(root,source)
    assert.ok(resolved.startsWith(root+path.sep))
    assert.equal(createHash('sha256').update(fs.readFileSync(resolved)).digest('hex'),hash,source)
  }
  return checks.length
}
console.log(JSON.stringify({run:name,testFiles:files.length,baselineMatched:baseline.length,
  catalogFiles:registered.size,directFiles:files.length-registered.size,directSuites:bySuite,
  directCases:direct.length,allCases:all.length,windowsPlanned:select(rows,'windows','win32').length+direct.length,
  sharedTitles:direct.filter(d=>rows.some(r=>r.name===d.name)).length,
  skippedToPassed:baseline.filter(r=>r.baseline==='skipped'&&r.outcome==='passed').map(r=>Number(r.id)),
  t01ReadMatched:read.length,os06Matched:tests.length,os06Observations:observed,
  os06HarnessMatches:fingerprints('harness.sha256'),os06CodeMatches:fingerprints('unchanged.sha256'),
  inventory:summary.inventory},null,2))
