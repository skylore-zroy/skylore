'use strict'
// Exercise only the offline comparator. All mutations are in a private copy.
const assert=require('node:assert/strict')
const {spawnSync}=require('node:child_process')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const root=path.resolve(__dirname,'../../..')
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'skylore-compare-'))
const work=path.join(tmp,'core')
const run='check.9mxtuH',archive='验证/OS-07-macos/'+run
const os06='验证/OS-06-macos/check.Y6Jyki'
const copy=file=>fs.cpSync(path.join(root,file),path.join(tmp,file),{recursive:true})
const check=()=>spawnSync(process.execPath,['tools/test/compare.cjs',run],{
  cwd:work,encoding:'utf8',shell:false,windowsHide:true,timeout:15000
})
function reject(label,local,change,reason){
  const p=path.join(tmp,local)
  const old=fs.existsSync(p)?fs.readFileSync(p,'utf8'):null
  try{
    const value=change(old)
    assert.notEqual(value,old)
    if(value===null)fs.unlinkSync(p)
    else fs.writeFileSync(p,value)
    const result=check()
    assert.ifError(result.error)
    assert.equal(result.status,1,label)
    assert.match(result.stderr,reason)
    console.log('REJECT',label)
  }finally{
    if(old===null)fs.unlinkSync(p)
    else fs.writeFileSync(p,old)
  }
}
try{
  for(const f of ['core/tools/test','core/test','verify-windows.ps1','验证/OS-01/compare.ZYAaCO/base.tap',
    '验证/OS-01/read.nUcGXz/base.tests',archive+'/summary.json'])copy(f)
  for(const batch of ['legacy','platform','darwin','windows'])
    for(const ext of ['jsonl','tap'])copy(archive+'/'+batch+'.'+ext)
  for(const f of ['current-runtime.tests','current-scheduling.tests','clients.tests','dock.tests',
    'current-runtime.observed','current-scheduling.observed','harness.sha256','unchanged.sha256'])copy(os06+'/'+f)
  for(const row of fs.readFileSync(path.join(tmp,os06,'unchanged.sha256'),'utf8').trimEnd().split(/\r?\n/))
    copy('core/'+row.slice(66))

  const ok=check()
  assert.equal(ok.status,0,ok.stderr)
  const r=JSON.parse(ok.stdout)
  assert.deepEqual([r.testFiles,r.catalogFiles,r.directFiles,r.directCases,r.sharedTitles,r.allCases,r.windowsPlanned],
    [62,52,10,23,8,346,204])
  assert.deepEqual(r.directSuites,{resilience:18,regression:5})
  const prior=JSON.parse(fs.readFileSync(path.join(root,archive,'comparison.json'),'utf8'))
  for(const k of Object.keys(prior))if(k!=='testFiles')assert.deepEqual(r[k],prior[k],k)
  console.log('MATCH',run,'158 baseline, 3 T01, 21 OS-06, 8 observations, 323 historical cases unchanged')
  const suite='core/test/platform/windows/regression/'
  const file=suite+'chain.test.js'
  const unknown=/Update the catalog for changed test files/
  reject('unknown general test file','core/test/unlisted.test.js',()=>'',unknown)
  reject('unknown direct test file',suite+'unlisted.test.js',()=>'',unknown)
  reject('missing direct test file',file,()=>null,/ENOENT.*chain\.test\.js/)
  reject('missing direct case',file,s=>s.replace(/^test\(/m,'test.skip('),/chain\.test\.js/)
  reject('extra direct case',file,s=>s+"\ntest('extra',()=>{})\n",/chain\.test\.js/)
  reject('duplicate direct declaration','verify-windows.ps1',s=>s.replace("  'chain.test.js',","  'chain.test.js',\n  'chain.test.js',"),/regression file list/)
  reject('duplicate direct case name',suite+'static.test.js',s=>{
    const titles=[...s.matchAll(/^test\('([^']+)'/gm)]
    return s.replace(titles[1][1],titles[0][1])
  },/case assignments/)
  reject('direct suite also in catalog','core/tools/test/platform.tsv',
    s=>s.trimEnd()+'\nwindows-sim\t'+file.slice(5)+'\tregistered-again\n',/Duplicate catalog and direct suite/)
  reject('historical result moved to same-titled Windows file',archive+'/darwin.jsonl',
    s=>s.replace('test/platform/darwin/resilience/crash.test.js','test/platform/windows/resilience/recovery.test.js'),/unexpected: test\/platform\/windows\/resilience/)
  reject('missing historical case',archive+'/legacy.jsonl',s=>s.slice(s.indexOf('\n')+1),/not_run:/)
  reject('duplicate historical case',archive+'/legacy.jsonl',s=>s.slice(0,s.indexOf('\n')+1)+s,/duplicate:/)
  reject('historical pass replaced with skip',archive+'/legacy.jsonl',s=>s.replace('"passed"','"skipped"'),/skipped:/)
  assert.equal(check().stdout,ok.stdout)
  console.log('MATCH pristine copy after all negative cases')
}finally{
  fs.rmSync(tmp,{recursive:true})
}
