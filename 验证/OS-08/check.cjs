'use strict'
// Cross-check the two OS-07 selections without changing either runner.
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
const {execFileSync}=require('node:child_process')
const root=path.resolve(__dirname,'../..')
process.chdir(root)
const read=p=>fs.readFileSync(p,'utf8')
const lines=p=>read(p).trimEnd().split(/\r?\n/)
const json=p=>JSON.parse(read(p))
function hashes(file){
  const list=lines(file)
  for(const row of list){
    const [,expected,f]=/^([a-f0-9]{64})  (.+)$/.exec(row)||[]
    assert.ok(f&&!path.isAbsolute(f)&&!f.split(/[\\/]/).includes('..'),file)
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'),expected,f)
  }
  return list.length
}
const windows=require('../../core/src/platform/windows')
const {CONTRACT_METHODS,platform}=require('../../core/src/platform/windows/adapter')
assert.equal(windows,platform)
assert.equal(CONTRACT_METHODS.length,14)
for(const f of [...CONTRACT_METHODS,'findCLI','executable','spawnClient'])assert.equal(typeof windows[f],'function',f)
const host=require('../../core/src/platform')
assert.equal(require('../../core/src/platform/common/contract').runtime(host),host)
if(process.platform==='darwin')assert.equal(host,require('../../core/src/platform/darwin'))
if(process.platform==='win32')assert.equal(host.launch,windows.launch)
const ps=read('verify-windows.ps1')
function array(name){
  const block=ps.split('$'+name+' = @(')[1].split(/\r?\n\)/)[0]
  return [...block.matchAll(/^\s*'([^']+)'[,]?\s*$/gm)].map(x=>x[1])
}
const required=array('requiredDeliveryFiles')
assert.equal(required.length,56)
for(const f of required)assert.ok(fs.statSync(f).isFile(),f)
for(const file of ['skylore.ps1','skylore.cmd','verify-windows.ps1','core/tools/windows/install-entry.ps1','core/tools/windows/uninstall-entry.ps1'])
  assert.match(read(file),/^[\x00-\x7f]+$/,file)
for(const file of ['skylore.ps1','skylore.cmd'])assert.ok(read(file).includes('core\\l0\\cli.mjs'))
assert.ok(read('skylore').includes('core/l0/cli.mjs'))
const manifests={}
for(const group of ['03-wire','05-windows','06-windows','07-windows'])
  manifests[group]=hashes('验证/OS-'+group+'/manifest.sha256')
const {inventory,select,compare,key}=require('../../core/tools/test/catalog.cjs')
const rows=inventory(),catalog=new Set(rows.map(r=>r.file)),direct=[]
const win=select(rows,'windows','win32')
const layers=Object.fromEntries(['common','windows-sim','windows'].map(l=>[l,win.filter(r=>r.layer===l).length]))
assert.deepEqual(layers,{common:75,'windows-sim':92,windows:14})
for(const [suite,n] of [['resilience',18],['regression',5]]){
  const dir='test/platform/windows/'+suite+'/'
  const titles=[]
  for(const file of array(suite+'Files')){
    assert.ok(fs.statSync('core/'+dir+file).isFile(),file)
    if(!file.endsWith('.test.js'))continue
    assert.ok(!catalog.has(dir+file),'double-counted direct suite: '+file)
    for(const m of read('core/'+dir+file).matchAll(/^test\('([^']+)'/gm)){
      direct.push({suite,file:dir+file,name:m[1]})
      titles.push(m[1])
    }
  }
  assert.equal(new Set(titles).size,n)
  assert.deepEqual(titles.sort(),array('required'+suite[0].toUpperCase()+suite.slice(1)+'Tests').sort())
}
const disk=fs.readdirSync('core/test',{recursive:true}).filter(f=>f.endsWith('.test.js')).map(f=>'test/'+f.split(path.sep).join('/'))
const all=[...rows,...direct]
assert.deepEqual([...new Set(all.map(r=>r.file))].sort(),disk.sort())
assert.equal(new Set(all.map(key)).size,all.length)
const report={host:process.platform,node:process.version,windowsNative:'not executed by this check',
  windowsExports:17,requiredFiles:required.length,manifests,catalogFiles:catalog.size,
  directFiles:disk.length-catalog.size,tests:all.length,windowsPlan:{layers,catalog:win.length,direct:direct.length,
  total:win.length+direct.length},duplicateTitles:direct.filter(d=>rows.some(r=>r.name===d.name)).length}
const run=process.argv[2]
if(run){
  assert.match(run,/^run\.[A-Za-z0-9]{6}$/)
  const dir='验证/OS-08/'+run+'/'
  // Do not rewrite the fingerprints of an already completed run.
  if(run==='run.AjTvHC'){
    const before=lines(dir+'inputs.sha256'),after=lines('验证/OS-08/recheck/inputs.sha256')
    assert.deepEqual(after.map(r=>r.slice(66)),before.map(r=>r.slice(66)))
    const changed=after.filter((r,i)=>r!==before[i]).map(r=>r.slice(66))
    assert.deepEqual(changed,['core/tools/test/compare.cjs'])
    report.verifiedInputs=hashes('验证/OS-08/recheck/inputs.sha256')
    const latest=JSON.parse(execFileSync(process.execPath,['core/tools/test/compare.cjs','check.9mxtuH'],{encoding:'utf8'}))
    assert.deepEqual(latest,json('验证/OS-08/recheck/comparison.json'))
    assert.deepEqual([latest.catalogFiles,latest.directFiles,latest.directCases,latest.allCases,latest.windowsPlanned],
      [catalog.size,disk.length-catalog.size,direct.length,all.length,report.windowsPlan.total])
    report.recheck={changed,unchanged:before.length-changed.length,baseline:latest.baselineMatched,
      independent:latest.directSuites,duplicateTitles:latest.sharedTitles}
  }else report.verifiedInputs=hashes(dir+'inputs.sha256')
  const summary=json(dir+'summary.json')
  assert.equal(summary.mode,'headless')
  assert.equal(summary.host,'darwin')
  assert.deepEqual(summary.issues,[])
  const events=summary.batches.flatMap(b=>lines(dir+b.name+'.jsonl').map(l=>JSON.parse(l)))
  const {results,errors}=compare(rows,select(rows,'headless','darwin'),events)
  assert.deepEqual(errors,[])
  assert.equal(results.filter(r=>r.outcome==='passed').length,307)
  const t01=results.filter(r=>r.file==='test/platform/contract/read.test.js'&&r.outcome==='passed')
  assert.equal(t01.length,3)
  const hostDir=dir+'windows-host/'
  const status=new Map()
  const hostGroups={
    common:['common'], 'windows-contract':['windows/contract'],
    'windows-clients-installation':['windows/clients','windows/installation'],
    'windows-runtime':['windows/runtime']
  }
  let passed=0,skipped=0
  for(const suite of ['resilience','regression','common','windows-contract','windows-clients-installation','windows-runtime']){
    const tap=lines(hostDir+suite+'.tap')
    const cases=tap.filter(l=>/^ok \d+ - /.test(l))
    for(const k of ['fail','todo','cancelled'])assert.ok(tap.includes('# '+k+' 0'),suite)
    assert.ok(tap.includes('# tests '+cases.length))
    for(const l of cases){
      const title=l.replace(/^ok \d+ - /,'').replace(/ # SKIP$/,'')
      const skip=l.endsWith(' # SKIP')
      if(skip)skipped++;else passed++
      const matches=hostGroups[suite]
        ?results.filter(r=>r.name===title&&hostGroups[suite].some(p=>r.file.startsWith('test/platform/'+p+'/')))
        :direct.filter(r=>r.name===title&&r.suite===suite)
      assert.equal(matches.length,1,title)
      const [entry]=matches
      assert.ok(!status.has(key(entry)),title)
      assert.equal(skip,entry.suite?entry.file.endsWith('/native.test.js'):entry.layer==='windows')
      if(!entry.suite)assert.equal(entry.outcome,skip?'not_run':'passed')
      status.set(key(entry),skip?'skipped':'passed')
    }
  }
  assert.deepEqual([passed,skipped,status.size],[115,17,132])
  const coverage=[...results,...direct].map(r=>[r.id||'',r.layer||r.suite,r.outcome||'not_run',status.get(key(r))||'not_run',r.file,r.name])
  const total=(a,b)=>coverage.filter(r=>r[2]===a&&r[3]===b).length
  assert.deepEqual([total('passed','passed'),total('not_run','passed'),total('not_run','skipped'),total('not_run','not_run')],[95,20,17,2])
  const chain=json(hostDir+'chain.json')
  assert.deepEqual(chain.reviews,['revise','pass'])
  assert.equal(chain.backend,'darwin-shared')
  for(const key of ['deliveryReady','continuationMatched','resultPreserved','receiptIdempotent','isolationVerified','processesExited'])
    assert.equal(chain[key],true,key)
  report.rerun={run,headless:events.length,t01:t01.length,windowsHost:{passed,skipped},
    duplicatePasses:total('passed','passed'),directPassed:total('not_run','passed'),directSkipped:3,
    uniquePassed:events.length+total('not_run','passed'),notSelectedInHeadless:{dock:2,nativeWindows:14}}
  if(process.argv.includes('--table')){
    console.log(['os01_id\tgroup\theadless\twindows_suite_on_mac\tfile\tname',...coverage.map(row=>row.join('\t'))].join('\n'))
    process.exit(0)
  }
  if(process.argv.includes('--archive')){
    const base='验证/OS-07-macos/check.9mxtuH/'
    const raw=lines(base+'coverage.tsv').slice(1).map(l=>l.split('\t'))
    const actual=raw.filter(r=>r[3]==='true').map(r=>({file:r[5],name:r[7],outcome:r[4]}))
    const prior=compare(rows,select(rows,'macos','darwin'),actual)
    assert.deepEqual(prior.errors,[])
    assert.equal(read(base+'baseline-158.tsv'),read('验证/OS-07-macos/check.XoHTy4/baseline-158.tsv'))
    assert.equal(prior.results.filter(r=>r.id&&r.outcome==='passed').length,158)
    const dock=prior.results.filter(r=>r.layer==='dock')
    assert.equal(dock.length,2)
    assert.ok(dock.every(r=>r.outcome==='passed'))
    const app='构建/Skylore-L2.app'
    execFileSync('/usr/bin/codesign',['--verify','--strict',app])
    for(const [field,expected] of [['NODE',process.execPath],['ENGINE_ROOT',path.join(root,'core')]])
      assert.equal(execFileSync('/usr/bin/plutil',['-extract',field,'raw',app+'/Contents/Info.plist'],{encoding:'utf8'}).trim(),expected)
    report.archive={macos:'check.9mxtuH',passed:actual.length,baseline:158,dock:2,signatureAndPaths:true,
      note:'Historical results only. The offline comparison separately checks 52 catalog and 10 direct test files.'}
  }
}
console.log(JSON.stringify(report,null,2))
