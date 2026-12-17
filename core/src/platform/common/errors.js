'use strict'
const error=code=>Object.assign(new Error(code),{code})
const check=(condition,code)=>{if(!condition)throw error(code)}
const codeOf=e=>/^[A-Z][A-Z0-9_]{1,80}$/.test(e?.code||'')?e.code:'LOCAL_FAILURE'
module.exports={error,check,codeOf}
