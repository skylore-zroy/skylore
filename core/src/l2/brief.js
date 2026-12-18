'use strict'
// Shared by CLI preflight and the worker transaction. A technical direction
// is prose, never a list of commands or a grant of additional permissions.
function plan(value){
  if(typeof value!=='string'||!value.trim())throw Object.assign(Error('PLAN_REQUIRED'),{code:'PLAN_REQUIRED'})
  if(value.length>16000||value.includes('\0'))throw Object.assign(Error('INVALID_PLAN'),{code:'INVALID_PLAN'})
  return value.trim()
}
module.exports={plan}
