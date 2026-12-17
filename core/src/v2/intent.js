'use strict'
// Only the current send can authorize dispatch. Ignore quoted examples, code and reported speech.
function explicit(text,startIntent){
  const plain=text.normalize('NFKC').replace(/`{3}[\s\S]*?(?:`{3}|$)|^>.*$|“[^”]*”|「[^」]*」|"[^"]*"|'[^']*'|‘[^’]*’|`[^`]*`/gm,' ').trim()
  if(!plain||/(?:不要|不许|不用|不准|暂不|先不|不必|别|禁止|不得|无需|不能|不需要|暂缓|停止|暂停).{0,10}(?:启动|开发|执行|开始|实施|动手|开工|做|修改|改动|写代码)|(?:只|仅|先)(?:是|想|要|需|做|请|和我|跟我)*[讨论商聊咨询问]|(?:只|仅)(?:看|查|汇报|分析|评估)|(?:^|[，,。!\n])\s*(?:请)?(?:先)?(?:暂停|停下|终止|先别动)/u.test(plain))return false
  if(/^(?:请)?(?:等我|待我)|(?:先别|先不|暂不|不要|不得|禁止)(?:继续|动手|开工)|(?:do not|don't|never)\s+(?:start|begin|implement)/iu.test(plain))return false
  if(/(?:^|[，,。!！\n])\s*(?:请)?(?:先|暂时)?(?:不要|不许|禁止|暂停|停下|终止|停工|暂缓|停止)(?:$|[，,。!！\n])/u.test(plain))return false
  if(startIntent==='explicit_action')return true
  if(startIntent!=null&&startIntent!=='explicit_text')return false
  if(/(?:要|需要|还需|要花)?多久|多长时间|多少钱|难不难|能不能|可不可以|行不行|好不好|是否可行|(?:^|[，,。])\s*(?:我们)?(?:讨论|聊聊|咨询|解释|假设|试想)|(?:行|可以|合适|好|对|怎么样)吗[?？。!！\s]*$|如果|假如|假设|倘若|要是|比如说|举个例|例如|仅供讨论|只是举例|并非指令|不是指令|(?:等|待)(?:到)?(?:确认|批准|我)|(?:^|[，,。])\s*(?:请问|想问|能否|是否|可以吗|要不要)|\b(?:if|whether|example)\b/iu.test(plain))return false
  return plain.split(/[,，。;；!！\n]/u).some(part=>{
    const s=part.replace(/\s+/g,'')
    if(/[?？吗呢]|能不能|是否|能否|可否|可以不|好不好|如果|假如|讨论|举例|例如|怎么|如何|什么时候|进度|进展|考虑|计划何时|建议|原因|是什么|为什么|要不要|等待|待我|之后|以后|再说|再执行|再开发|再开始|解释|意思|表示|说过|字样|文案/u.test(s))return false
    return /^(?:请|现在|就|直接|立即|马上|正式|开始|帮我|给我|团队|你们|继续){0,6}(?:按(?:照)?[^,。]{1,46}?(?:方案|计划|要求|任务书|内容|项|决定|原定分工))?(?:现在|立即|开始)?(?:先做方案|开始执行|开始开发|开始实施|执行|实施|开工|开发|实现|修复|改造|动手|启动开发|落实|开始做)(?!前|后|时|中|过|了|者|团队|工具|模式|按钮|命令|一词|的|阶段|细节|过程|能力|效率|情况|方案|计划|进度|状态|问题|流程|条件|建议|结果|权限|方式|说明|周期|预算|人员|成本|环境|难度|风险|可能性|可行性)/u.test(s)||
      /^(?:please\s+)?(?:start|begin|proceed with)\s+(?:development|implementation|work|coding|the plan|execution)\b/i.test(part.trim())
  })
}
function disposition(intent){return {new_task:'accepted',question:'answer',supplement:'supplement',needs_target:'needs_target'}[intent]}
module.exports={explicit,disposition}
