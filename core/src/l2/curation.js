'use strict'
const {secret}=require('../l0/state-files')
const kinds={'已验证事实':'fact','已知问题':'problem','经验':'tip','已确认决策':'decision'}
const sensitive=s=>secret.test(s)||/密钥|密码|口令|令牌|私钥|\b(?:password|secret|token|api[ _-]?key|credentials?)\b|(?:gh[pousr]_|github_pat_|AKIA|xox[baprs]-)[\w-]{8,}/iu.test(s)
const uncertain=/[?？]|是否|能否|可否|吗[。！\s]*$|(?:待|仍需|请|需要|有待)(?:进一步)?(?:确认|核实|验证|定|复核)|尚未|未(?:经)?(?:确认|验证|核实)|不确定|推断|推测|推理|推论|猜测|怀疑|可能|估计|大概|假设|猜想|似乎|据说|预计|也许|或许|好像|需要确认|仅供参考|请问|\b(?:maybe|possibly|probably|might|could|guess|assume|pending|unverified|tentative|TODO|TBD)\b/iu
const external=/^\s*(?:>|＞|[“「『"])|提问|待确认|示例|范例|模板|引文|引用|摘录|转述|原文|转发|外部(?:资料|内容|来源)|参考资料|下文来自|用户原话|对方说|他人提供|用户(?:说|要求|提供)|(?:根据|来自|见)(?:文档|资料|网页|日志)|(?:文档|资料|日志|网页|邮件|对话)(?:显示|指出|记载|如下|内容|摘抄|[：:])|https?:\/\/|\b(?:example|quoted?|excerpt|source|transcript)\b|<\/?(?:pre|code|blockquote)\b|<!--/iu
const safe=(s,n)=>s.length>0&&s.length<=n&&!uncertain.test(s)&&!/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069`“”「」『』"<>]/u.test(s)

// Only explicit standalone labels in the member's own answer count. No
// inference from prose, continuation lines, repeated or ambiguous fields.
function extract(text){
  if(typeof text!=='string'||text.length>80000||sensitive(text))return {}
  const rows={progress:[],next:[],memory:[]}
  let fence
  for(const line of text.split(/\r\n?|\n/u)){
    const marker=/^\s*(`{3,}|~{3,})/u.exec(line)?.[1]
    if(fence){
      if(marker?.startsWith(fence)&&line.trim()===marker)fence=null
      continue
    }
    if(marker){fence=marker;continue}
    if(external.test(line)||/(?:`{3}|~{3})/u.test(line))return {}
    const m=/^ {0,2}(?:[-*] )?(阶段进展|下一步|已验证事实|已知问题|经验|已确认决策)\s*[：:]\s*(.+)$/u.exec(line)
    if(!m)continue
    const [,label,body]=m
    if(label==='阶段进展')rows.progress.push(body.trim())
    else if(label==='下一步')rows.next.push(body.trim())
    else rows.memory.push({kind:kinds[label],body})
  }
  const result={},[progress]=rows.progress,[next]=rows.next
  if(rows.progress.length===1&&safe(progress,180))
    result.checkpoint={progress,...(rows.next.length===1&&safe(next,180)?{next}:{})}
  if(rows.memory.length===1){
    const {kind,body}=rows.memory[0]
    const m=/^([^：:|｜—]+)[：:|｜—](.+)$/u.exec(body)
    const topic=m?.[1].trim(),value=m?.[2].trim()
    if(topic&&value&&safe(topic,80)&&safe(value,1200))result.memory={kind,topic,text:value}
  }
  return result
}

// Small bilingual vocabulary for recurring engineering topics. Unknown
// Chinese phrases retain adjacent character pairs, English retains words.
const synonyms=[
  [/重试|重投|重发|再试|\b(?:retries|resend|retransmit)\b/gu,'retry'],
  [/断线|断连|掉线|断开连接|\bdisconnected\b/gu,'disconnect'],
  [/重连|重新连接/gu,'reconnect'],[/信箱|邮箱/gu,'mailbox'],[/消息|\bmessages\b/gu,'message'],
  [/投递|送达/gu,'delivery'],[/超时|\btime out\b/gu,'timeout'],[/退避/gu,'backoff'],
  [/幂等性?|\bidempotent\b/gu,'idempotency'],[/去重/gu,'deduplication'],
  [/断点|检查点/gu,'checkpoint'],[/缓存/gu,'cache'],[/失效/gu,'invalidation'],
  [/串口|串行端口|\bserial port\b/gu,'serial'],[/波特率|\bbaud rate\b/gu,'baud'],
  [/固件/gu,'firmware'],[/升级/gu,'upgrade'],[/导出/gu,'export'],[/看门狗/gu,'watchdog']
]
const common=/已知问题|注意事项|处理方法|使用说明|解决方案|设置|配置|参数|问题|故障|方法|方案|机制|策略|规则|说明|处理|经验|验证|测试|开发环境|运行环境|环境|设备|版本|系统|模块|优化|流程|文档|指南|总结|常见|排查|记录|操作|工作|工程|项目|基础|通用|功能|解决|建议|相关|关于|以及|如何|的|与|和|\b(?:a|an|the|and|of|for|on|after|when|how|to|in|with|settings?|config(?:uration)?|polic(?:y|ies)|strategy|handling|rules?|notes?|issues?|problems?|devices?|versions?|tests?)\b/gu
function terms(topic){
  let s=topic.normalize('NFKC').toLowerCase()
  for(const [pattern,word] of synonyms)s=s.replace(pattern,' '+word+' ')
  s=s.replace(common,' ')
  const words=new Set(s.match(/[a-z][a-z0-9]+/gu))
  for(const m of s.matchAll(/(?=([\u3400-\u9fff]{2}))/gu))words.add(m[1])
  return words
}
function constraints(s){
  const tokens=s.normalize('NFKC').toLowerCase().match(/[a-z]*[-+]?\d+(?:[._-]\d+)*(?:\s*(?:ms|hz|mhz|khz|mb|gb|秒|毫秒|分钟|次|%))?[a-z]*|[一二三四五六七八九十百千]+(?:次|秒|分钟|毫秒|版)|(?:设备|板卡|机型|型号|版本|通道|\b(?:device|board|model|version|channel)\b)\s*[a-z甲乙丙丁一二三四]+|[甲乙丙丁](?=设备|板卡)|\b[a-z]\b/gu)||[]
  return [...new Set(tokens.map(x=>x.replace(/\s+/gu,'')))].sort().join('|')
}
function suggest(rows){
  if(!Array.isArray(rows))return []
  // Bound comparisons even after a long archive has accumulated.
  const recent=rows.filter(n=>n?.id&&(!n.status||['current','archive'].includes(n.status))&&!n.retiredAt&&
    typeof n.topic==='string'&&typeof n.text==='string'&&!sensitive(n.topic+' '+n.text))
    .sort((a,b)=>String(b.updatedAt||'').localeCompare(String(a.updatedAt||''))).slice(0,128)
    .map(n=>({n,words:terms(n.topic),limits:constraints(n.topic+' '+n.text)}))
  const pairs=[]
  for(const [i,a] of recent.entries()){
    if(a.words.size<2)continue
    for(let j=i+1;j<recent.length;j++){
      const b=recent[j]
      if(a.n.memberId!==b.n.memberId||a.n.kind!==b.n.kind||a.n.id===b.n.id||a.limits!==b.limits)continue
      let hits=0
      for(const word of a.words)if(b.words.has(word))hits++
      const score=2*hits/(a.words.size+b.words.size)
      if(hits>=2&&score>=0.8)pairs.push({a:a.n,b:b.n,score})
    }
  }
  return pairs.sort((x,y)=>y.score-x.score).slice(0,4).map(({a,b})=>({
    ids:[a.id,b.id],topics:[a.topic,b.topic],reason:'主题包含相近的技术术语，请核对适用范围后再合并。'
  }))
}
module.exports={extract,suggest}
