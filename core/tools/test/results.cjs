'use strict'
// Record file + case name from node:test itself, independent of TAP numbering.
// Never serialize messages, protocol data, stdout or the worker environment.
const path=require('node:path')
module.exports=async function* results(events){
  for await(const {type,data} of events){
    if(type!=='test:pass'&&type!=='test:fail')continue
    const file=path.relative(process.cwd(),data.file||'').split(path.sep).join('/')
    const cancelled=['cancelledByParent','testAborted'].includes(data.details?.error?.failureType)
    const outcome=data.todo?'todo':data.skip?'skipped':cancelled?'cancelled':type==='test:fail'?'failed':'passed'
    yield JSON.stringify({file,line:data.line,name:data.name,outcome})+'\n'
  }
}
