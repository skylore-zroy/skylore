'use strict'
const {configuredModel}=require('../v2/common')

// Planning hints only. CLI names can mask a different model, so leave defaults
// unclassified. Keep connection details and arbitrary model strings off the wire.
function tier(model){
  const name=String(model||'').trim().split('/').pop().trim()
  if(!name||/^(auto|default|unknown|inherit|latest)$/i.test(name))return '待确认'
  return /^(gpt|gemini)(?=$|[0-9._:-])/i.test(name)?'高级':'中级'
}
function staffing(p,members){
  const groups={'高级':[],'中级':[],'待确认':[]}
  for(const m of members)groups[tier(configuredModel(p,m))].push(m.name)
  return groups
}
const staffingAdvice='组队建议，用户指定优先。staffing 按配置暂分 GPT、Gemini 为高级，其余已知模型为中级，待确认项参考 Project 已核实的信息。按复杂度、风险和依赖判断规模。大任务由高级带中级，小任务由中级带中级，预留 1–2 位高级顾问。指定顾问带队时，由顾问直接指导中级成员。技术咨询和方案澄清由顾问、Project、子 Agent 直接沟通，Delivery 无需转述。在满足验收和工期的前提下，综合调用、协调和返工成本，优先等效低成本人选。按现有岗位灵活安排，人手不足不强凑，不因此改绑或增员。'

function instructions(t,s){
  if(s.l2Mail){
    const type=s.l2Mail.type
    if(type==='staff')return 'Project 请示已满 10 分钟，用户未回复。根据实际情况自主决定是否增加一名正式成员，返回 {"action":"approve"} 或 {"action":"reject"}，正文给出理由。只能批准本次新增，不能代用户批准换人。'
    if(type==='alert')return '你是本任务的 Delivery。依据 required.letter 核查阻塞，优先协助原成员恢复。未知的执行不能重发。正文说明诊断、证据和下一步。返回 {"action":"observe"}。对未领取的排队步骤可用 {"action":"transfer","to":"成员名"} 申请换人，需用户批准。可用 {"action":"escalate"} 仅将确有取舍的事项告知 Project。缺人时可附 staff:{"name":"岗位名","role":"职责","reason":"缺口"} 申请增员。'
    if(type==='decision')return '你是 Project。Delivery 上报原会话恢复失败或人员缺口。正文向用户简要说明已完成内容、现状与选择，请用户裁决。若需要增员且 letter.request 为空，提供 staff:{"name":"新成员名","role":"职责","reason":"原因"}。待用户回答，不能自行提前授权。'
    if(type==='reply')return '这是本任务中的定向回复。核对结论并记录影响。无需重复回信。'
    return '直接回答 required.letter 的发件人，正文即回信，无需 Delivery 转述。给出必要结论和依据，新增正式工作或联调再联系 Delivery。'
  }
  if(s.kind==='coordinate')return 'Delivery 处理 required.issue。原样带回 issueId、issueRev、stepId、attemptId、planRev 和 action。outage 表示停工，先选 repair 在同一原生会话按原权限恢复，给出仅接续未完成工作的指令，无法恢复用 escalate 上报 Project。普通技术缺陷可选择原人 repair 或另加 to 为 candidates 中准确的 name，需原报告者复验时再加 recheck:true。换人由用户审批。'
  return ''
}
module.exports={instructions,staffing,staffingAdvice}
