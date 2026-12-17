'use strict'
// Stable error contract shared with core/src/l0/local.js. Unknown failures map
// to LOCAL_FAILURE so callers never leak arbitrary strings as protocol codes.
function error(code,cause){
  const e=Object.assign(new Error(code),{code})
  if(cause!==undefined)e.cause=cause
  return e
}
function check(condition,code){
  if(!condition)throw error(code)
  return condition
}
function codeOf(e){
  return /^[A-Z][A-Z0-9_]{1,80}$/.test(e?.code||'')?e.code:'LOCAL_FAILURE'
}
module.exports={error,check,codeOf}
