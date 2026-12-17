'use strict'
// Never parse a control block from a partial reply. Only a bounded prefix goes
// to the host's normal public-text redaction path, never to the error message.
const limit=80000
const labels={
  RESPONSE_LENGTH:'服务报告内容被截断',
  RESPONSE_FILTERED:'服务报告内容被过滤',
  RESPONSE_INCOMPLETE:'连接中断或响应不完整',
  RESPONSE_TOO_LONG:'回复超出长度限制'
}
class IncompleteReply extends Error{
  constructor(code,text='',length=text.length){
    super(labels[code]+'，请核实原尝试')
    this.code=code
    this.receivedChars=length
    Object.defineProperty(this,'fragment',{value:text.slice(0,limit).replace(/[\uD800-\uDBFF]$/,'')})
  }
}
function finishCode(reason){
  if(reason==='stop')return null
  if(reason==='length'||reason==='max_tokens')return 'RESPONSE_LENGTH'
  if(reason==='content_filter')return 'RESPONSE_FILTERED'
  return 'RESPONSE_INCOMPLETE'
}
function checkAnswer(text){
  if(typeof text==='string'&&text.length>limit)throw new IncompleteReply('RESPONSE_TOO_LONG',text)
  return text
}
module.exports={limit,IncompleteReply,finishCode,checkAnswer}
