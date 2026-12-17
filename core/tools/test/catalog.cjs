'use strict'
const fs=require('node:fs'),path=require('node:path')
const {createHash}=require('node:crypto')
const layers=['common','darwin','dock','windows-sim','windows']
const key=r=>r.file+'\t'+r.name
function readTable(file){
  const [columns,...lines]=fs.readFileSync(path.join(__dirname,file),'utf8').trimEnd().split(/\r?\n/)
  const header=columns.split('\t')
  return lines.map(line=>{
    const parts=line.split('\t')
    if(parts.length!==header.length)throw Error('Malformed row in '+file)
    return Object.fromEntries(header.map((h,i)=>[h,parts[i]]))
  })
}
// OS-01 normalized TAP lines: compare every original name, order and skip
// marker. Successful execution of #11 is still required in the full Mac run.
function verifyNames(rows,expected){
  const text=rows.map((r,i)=>'ok '+(i+1)+' - '+r.name+(r.baseline==='skipped'?' # SKIP':'')+'\n').join('')
  if(createHash('sha256').update(text).digest('hex')!==expected)throw Error('OS-01 case list mismatch')
}
function inventory(){
  const base=readTable('os01.tsv'),extra=readTable('platform.tsv')
  if(base.length!==158||base.some((r,i)=>Number(r.id)!==i+1||r.baseline!==(i===10?'skipped':'passed')))
    throw Error('Invalid baseline numbering or outcomes')
  verifyNames(base,'d9aaf60335ebfdf5df765216dc2102c47d5fd775f3aa520fad0d5c33dde4f347')
  verifyNames(extra.filter(r=>r.file==='test/platform/contract/read.test.js'),
    'df0c5c12e9debd5267f4554aeee962912daf782feff5e7871baabbda15a11576')
  const rows=[...base,...extra],seen=new Set()
  for(const r of rows){
    if(!layers.includes(r.layer)||!/^test\/[\w/-]+\.test\.js$/.test(r.file)||!r.name||seen.has(key(r)))
      throw Error('Invalid or duplicate test: '+key(r))
    seen.add(key(r))
  }
  return rows
}
function select(rows,mode,host){
  if(!['darwin','win32'].includes(host))throw Error('Unsupported test host')
  if(mode==='common')return rows.filter(r=>r.layer==='common')
  if(mode==='windows-sim')return rows.filter(r=>r.layer==='windows-sim')
  if(mode==='windows'&&host==='win32')return rows.filter(r=>['common','windows-sim','windows'].includes(r.layer))
  if(['macos','headless'].includes(mode)&&host==='darwin')
    return rows.filter(r=>r.layer!=='windows'&&(mode!=='headless'||r.layer!=='dock'))
  throw Error('Mode '+mode+' is unavailable on '+host)
}
function compare(rows,selected,actual){
  const allowed=new Set(selected.map(key)),found=new Map(),errors=[]
  for(const r of actual){
    const k=key(r)
    if(!allowed.has(k))errors.push('unexpected: '+k)
    if(found.has(k))errors.push('duplicate: '+k)
    found.set(k,r)
  }
  const results=rows.map(r=>{
    const k=key(r),observed=found.get(k)
    const outcome=observed?.outcome||'not_run'
    if(allowed.has(k)&&outcome!=='passed')errors.push(outcome+': '+k)
    return {...r,line:observed?.line,outcome,selected:allowed.has(k)}
  })
  return {results,errors}
}
function counts(rows){
  const total={total:rows.length,passed:0,failed:0,skipped:0,not_run:0,cancelled:0,todo:0}
  for(const r of rows)total[r.outcome]++
  return total
}
module.exports={inventory,verifyNames,select,compare,counts,key,layers}
