'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {inventory,select,compare,counts,key}=require('../../../../tools/test/catalog.cjs')
const rows=inventory()
const passed=cases=>cases.map(({file,name})=>({file,name,outcome:'passed'}))
test('baseline order and the original Dock exception are pinned',()=>{
  const base=rows.filter(r=>r.id)
  assert.equal(base.length,158)
  assert.equal(new Set(base.map(key)).size,158)
  assert.deepEqual(base.filter(r=>r.baseline!=='passed').map(r=>r.id),['11'])
  assert.equal(base[10].layer,'dock')
  const selected=select(rows,'macos','darwin')
  const result=compare(rows,selected,passed(selected))
  assert.deepEqual(result.errors,[])
  assert.equal(counts(result.results.filter(r=>r.id)).passed,158)
})

test('common selection on either host excludes Swift, native installs, Dock and POSIX-only fixtures',()=>{
  const common=select(rows,'common','win32')
  assert.deepEqual(common,select(rows,'common','darwin'))
  assert.ok(common.some(r=>r.id==='1'))
  assert.equal(common.filter(r=>r.name.startsWith('T01 ')).length,3)
  assert.ok(common.some(r=>r.name.includes('project-scoped receipts')))
  assert.ok(common.every(r=>!r.file.includes('/darwin/')&&!r.file.includes('/windows/')&&
    !/Swift 6|Darwin|macOS|native Windows|real Dock/.test(r.name)))
  assert.throws(()=>select(rows,'macos','win32'))
  assert.throws(()=>select(rows,'windows','darwin'))
})

test('a skip, missing case, duplicate, failure or replacement cannot pass coverage',()=>{
  const pick=select(rows,'macos','darwin'),all=passed(pick)
  const check=items=>assert.ok(compare(rows,pick,items).errors.length)
  const [first,...rest]=all
  for(const outcome of ['failed','skipped','todo','cancelled'])check([{...first,outcome},...rest])
  check(rest)
  check([first,...all])
  check([{...first,name:'renamed'},...rest])
  check([{...first,file:'test/other.test.js'},...rest])
  check([...rest,rest[0]])
})

test('headless and foreign-platform exclusions remain visible as not run',()=>{
  for(const [mode,host] of [['headless','darwin'],['macos','darwin'],['windows','win32']]){
    const pick=select(rows,mode,host)
    const {results,errors}=compare(rows,pick,passed(pick))
    assert.deepEqual(errors,[])
    assert.ok(results.filter(r=>!r.selected).every(r=>r.outcome==='not_run'))
    assert.equal(counts(results).skipped,0)
    assert.equal(results.find(r=>r.id==='11').selected,mode==='macos')
    assert.equal(results.filter(r=>r.layer==='windows'&&r.selected).length,host==='win32'?14:0)
    assert.equal(results.filter(r=>r.layer==='dock'&&r.selected).length,mode==='macos'?2:0)
  }
})
