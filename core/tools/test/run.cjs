'use strict'
// Node-only entry point. No shell glob expansion or installed Skylore command.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {spawnSync,execFileSync}=require('node:child_process')
const {inventory,select,compare,counts,layers}=require('./catalog.cjs')
const root=path.resolve(__dirname,'../..'),host=process.platform
const windows=host==='win32'
const defaultMode=windows?'common':process.env.SKYLORE_DOCK_E2E==='1'?'macos':'headless'
const mode=process.argv[2]||defaultMode
const rows=inventory(),selected=select(rows,mode,host)
const byLayer=list=>Object.fromEntries(layers.map(l=>[l,list.filter(r=>r.layer===l).length]))
if(process.argv[3]==='--list'){
  console.log(JSON.stringify({mode,inventory:byLayer(rows),selected:byLayer(selected),files:[...new Set(selected.map(r=>r.file))]},null,2))
  process.exit(0)
}
if(process.argv.length>3)throw Error('Usage: node tools/test/run.cjs [common|macos|headless|windows-sim|windows] [--list]')
const mac=mode==='macos'||mode==='headless'
const parent=windows?os.tmpdir():path.resolve(root,'../验证/OS-07-macos')
fs.mkdirSync(parent,{recursive:true,mode:0o700})
const out=fs.mkdtempSync(path.join(parent,windows?'skylore-os07-':'check.'))
const save=(name,value)=>fs.writeFileSync(path.join(out,name),value,{mode:0o600})
console.log(out)
// Long TMPDIRs can trap the Swift driver and exceed Unix socket path limits.
// Common tests use the native temporary directory and only Node on PATH.
const temp=fs.realpathSync.native(fs.mkdtempSync(path.join(mac?'/private/tmp':os.tmpdir(),'sky07-')))
function folder(name){
  const dir=path.join(out,name)
  fs.mkdirSync(dir,{mode:0o700})
  return dir
}
const env={HOME:folder('profile'),CODEX_HOME:folder('codex'),SKYLORE_HOME:folder('home'),
  TMPDIR:temp+path.sep,TEMP:temp,TMP:temp,PATH:path.dirname(process.execPath),L0_TEST_IDLE:'1'}
if(mac){
  env.PATH+=path.delimiter+'/usr/bin:/bin'
  env.CLANG_MODULE_CACHE_PATH=folder('cache')
  if(mode==='macos')env.SKYLORE_DOCK_E2E='1'
}
if(windows){
  const system=process.env.SystemRoot
  Object.assign(env,{USERPROFILE:env.HOME,APPDATA:folder('roaming'),LOCALAPPDATA:folder('local'),
    OS:'Windows_NT',SystemRoot:system,WINDIR:system,ComSpec:process.env.ComSpec,PATHEXT:process.env.PATHEXT,
    PATH:[env.PATH,path.join(system,'System32'),path.join(system,'System32','WindowsPowerShell','v1.0')].join(path.delimiter)})
}
function checkDock(){
  const app=path.resolve(root,'../构建/Skylore-L2.app')
  const plist=key=>execFileSync('/usr/bin/plutil',['-extract',key,'raw',path.join(app,'Contents/Info.plist')],
    {env,encoding:'utf8'}).trim()
  execFileSync('/usr/bin/codesign',['--verify','--strict',app],{env})
  if(plist('ENGINE_ROOT')!==root||plist('NODE')!==process.execPath)
    throw Error('Dock is not built for this Core and Node. Run ./tools/l0/build-dock.sh in the isolated core.')
}
function suite(r){
  if(r.id)return 'legacy'
  if(r.file.startsWith('test/platform/windows/'))return 'windows'
  if(r.file.startsWith('test/platform/darwin/'))return 'darwin'
  return 'platform'
}
// A few files mix portable and OS-specific cases. Filter those files only,
// so a newly added case in a full suite cannot disappear behind a name filter.
function batches(){
  const runs=new Map()
  const files=new Set(selected.map(r=>r.file))
  for(const file of files){
    const cases=selected.filter(r=>r.file===file)
    const partial=rows.filter(r=>r.file===file).length!==cases.length
    const name=partial?'mixed':suite(cases[0])
    if(!runs.has(name))runs.set(name,{files:[],cases:[]})
    const batch=runs.get(name)
    batch.files.push(file)
    batch.cases.push(...cases)
  }
  return runs
}
const actual=[],issues=[],batchesRun=[]
function run(name,{files,cases}){
  const events=path.join(out,name+'.jsonl')
  const args=['--test','--test-concurrency='+(windows||name==='windows'?1:name==='legacy'?3:2),
    '--test-reporter=tap','--test-reporter-destination=stdout',
    '--test-reporter=./tools/test/results.cjs','--test-reporter-destination='+events]
  if(name==='mixed'){
    const escape=s=>s.replace(/[{}.*+?^$()|[\]\\]/g,'\\$&')
    args.push('--test-name-pattern=^(?:'+cases.map(r=>escape(r.name)).join('|')+')$')
  }
  const fd=fs.openSync(path.join(out,name+'.tap'),'wx',0o600)
  let result
  try{
    result=spawnSync(process.execPath,[...args,...files],{cwd:root,env,shell:false,windowsHide:true,stdio:['ignore',fd,fd]})
  }finally{fs.closeSync(fd)}
  if(result.status!==0)issues.push(name+' runner: '+(result.error?.code||result.signal||result.status))
  const lines=fs.existsSync(events)?fs.readFileSync(events,'utf8').split(/\r?\n/).filter(Boolean):[]
  const batch=lines.map(line=>JSON.parse(line))
  actual.push(...batch)
  batchesRun.push({name,files,expected:cases.length,...counts(batch)})
  console.log(name+': '+batch.filter(r=>r.outcome==='passed').length+'/'+cases.length+' passed')
}
try{
  if(mode==='macos')checkDock()
  for(const [name,batch] of batches())run(name,batch)
}catch(e){issues.push(e.message)}
const {results,errors}=compare(rows,selected,actual)
issues.push(...errors)
const fmt=rs=>counts(rs.filter(r=>r.selected))
const summary={mode,host,arch:process.arch,release:os.release(),node:process.version,
  baseline:counts(results.filter(r=>r.id)),added:counts(results.filter(r=>!r.id)),
  selected:fmt(results),inventory:counts(results),layers:Object.fromEntries(layers.map(l=>[l,counts(results.filter(r=>r.layer===l))])),
  batches:batchesRun,issues}
const columns=['id','baseline','layer','selected','outcome','file','line','name']
const table=rs=>[columns.join('\t'),...rs.map(r=>columns.map(k=>r[k]??'').join('\t'))].join('\n')+'\n'
save('coverage.tsv',table(results))
save('baseline-158.tsv',table(results.filter(r=>r.id)))
save('summary.json',JSON.stringify(summary,null,2)+'\n')
console.log(JSON.stringify(summary.selected))
if(issues.length){
  process.exitCode=1
  console.error(issues.slice(0,8).join('\n'))
  console.error('See summary.json and TAP files. Temporary directory retained: '+temp)
}else{
  // Swift leaves a .keep-directory marker. Preserve any unexpected fixture data.
  if(mac){
    fs.rmSync(env.CLANG_MODULE_CACHE_PATH,{recursive:true,force:true})
    for(const item of fs.readdirSync(temp,{withFileTypes:true})){
      if(!item.isDirectory()||!/^TemporaryDirectory\.[a-zA-Z0-9]+$/.test(item.name))continue
      const dir=path.join(temp,item.name)
      if(fs.readdirSync(dir).join()!=='.keep-directory')continue
      fs.unlinkSync(path.join(dir,'.keep-directory'))
      fs.rmdirSync(dir)
    }
  }
  try{fs.rmdirSync(temp)}catch{console.warn('Nonempty temporary directory retained: '+temp)}
}
