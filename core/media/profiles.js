'use strict'
// The same data and validation are used by the extension host and the offline webview.
const skyloreProfiles=(()=>{
 const positions=['项目协调员','开发工程师','代码审查员','数据分析师','算法工程师','仿真工程师','可视化工程师','文献研究员','测试工程师','技术顾问','项目负责人','执行指挥']
 function nextPosition(members,preferred=''){
   const used=new Set(members.map(x=>x.name))
   const title=preferred||positions.find(x=>!used.has(x))||'项目助理'
   if(!used.has(title))return title
   for(let i=2;;i++)if(!used.has(title+' '+i))return title+' '+i
 }
 // Only the old generated provider labels are eligible. Role rules, attribution and binding IDs stay untouched.
 function migrate(p){
   const changes=[]
   for(const m of p.members){
     if(m.titleChosen||!/^(?:codex|claude|deepseek|kimi)(?:\s*\d+)?$/i.test(m.name))continue
     const role=m.role?.trim()
     const title=({顾问:'技术顾问',开发:'开发工程师',分析:'数据分析师',策划:'项目策划',算法:'算法工程师',审核:'代码审查员',测试:'测试工程师'})[role]
     const preferred=typeof title==='string'?title:role&&role!=='项目助手'&&role.length<=18&&!/[。；，@＠]/.test(role)&&!/^(codex|claude|deepseek|kimi)/i.test(role)?role:''
     const old=m.name
     m.name=nextPosition(p.members,preferred)
     m.titleChosen=true
     changes.push({old,name:m.name})
   }
   return changes
 }
 const fields={
   algorithm:['算法设计','算法工程师','明确目标函数和约束，推导候选方法，给出复杂度、基线和可证伪的对照实验。'],
   data:['数据分析','数据分析师','先核对字段、单位、样本量、缺失值和分组口径，给出可复算的统计步骤、对照结果及不确定性。'],
   coding:['工程开发','开发工程师','标出接口、依赖、最小改动、测试和回滚步骤。区分建议、已完成的修改和实际测试结果。'],
   sim:['仿真建模','仿真工程师','列出模型假设、参数来源、单位、边界条件和验证基准，区分仿真结果与实测结果。'],
   visual:['可视化','可视化工程师','按读者的决策问题选择图形，说明坐标、单位、异常值处理及数据来源。'],
   review:['独立审核','代码审查员','按验收条件复核证据，列出问题、复现步骤和严重性，指出哪些问题需要人工裁决。'],
   research:['文献调研','文献研究员','整理可核查的原始来源，标出适用条件、分歧及证据缺口，无法联网时仅使用提供的材料。'],
   extract:['批量整理','资料专员','按字段提取并去重，保留原文位置，缺失项标成待确认，抽样复核。']
 }
 const sources={
   codex:'https://developers.openai.com/api/docs/guides/reasoning',
   claude:'https://platform.claude.com/docs/en/models/overview',
   deepseek:'https://api-docs.deepseek.com/updates/',
   kimi:'https://www.kimi.com/en/blog/kimi-k3-1-pro'
 }
 const cards=[
   ['gpt-6.3-astra','GPT-6.3 Astra','codex','high','algorithm data review sim coding','适合多步推导和约束检查。做统计时仍需核验原始数据。'],
   ['gpt-6.1-terra','GPT-6.1 Terra','codex','mid','coding data extract','适合边界清楚的推理、分析脚本与常规实现。'],
   ['gpt-6-luna','GPT-6 Luna','codex','light','extract','适合延迟敏感的分类与提取，重要结论交叉验证。'],
   ['claude-opus-5-5','Claude Opus 5.5','claude','high','coding review research','长流程工程任务、跨文件审查与资料综合。'],
   ['claude-sonnet-5-5','Claude Sonnet 5.5','claude','mid','coding visual review','适合迭代开发、界面实现与常规复核。'],
   ['claude-haiku-5-5','Claude Haiku 5.5','claude','light','extract','适合大量短文本的分类和字段抽取。'],
   ['deepseek-v4-pro','DeepSeek V4 Pro','deepseek','high','coding algorithm review','适合推理与编程任务，可作为算法方案的复核候选。'],
   ['deepseek-flash','DeepSeek V4.1 Flash','deepseek','mid','extract coding data','适合结构化整理、常规脚本与数据预处理。'],
   ['kimi-k3.1-pro','Kimi K3.1 Pro','kimi','high','research data sim visual coding','长资料综合、表格梳理和参数建模。复杂结论需核对出处。']
 ].map(([id,name,kind,tier,areas,reason])=>({id,name,kind,tier,areas:areas.split(' '),reason,url:sources[kind]}))
 const tiers={high:'高阶推理',mid:'中阶通用',light:'轻量快速'}
 function validate(x){
   if(!x||!Object.hasOwn(tiers,x.tier)||!Array.isArray(x.areas)||!x.areas.length||
     x.areas.some(a=>typeof a!=='string'||!Object.hasOwn(fields,a))||
     typeof x.note!=='string'||x.note.length>500)throw Error('请选择档位、至少一个专长，备注不超过 500 字')
   return {tier:x.tier,areas:[...new Set(x.areas)],note:x.note.trim()}
 }
 function ranked(ratings={},field=''){
   return cards.map(c=>{
     const r=ratings[c.id]
     return r?{...c,...validate(r),custom:true}:c
   }).filter(c=>!field||c.areas.includes(field)).sort((a,b)=>field?a.areas.indexOf(field)-b.areas.indexOf(field):0)
 }
 function prompt(field,ratings={}){
   const [work,role,guide]=fields[field]
   const choices=ranked(ratings,field).map(m=>m.name+'（'+tiers[m.tier]+'）')
   return ['请为「'+work+'」任务推荐分工，先给出建议，等待我确认。','任务目标：[填写目标与约束]',
     '建议职责：'+role+'。'+guide,
     '候选模型：'+(choices.join('、')||'暂无匹配，请说明还需要哪些能力')+'。',
     '模型分档仅供参考。只从下方列出的成员中推荐主办人和独立复核人，先核实连接是否可用，说明依据与备选方案。模型版本未知时标明未知，人员不足时交由我复核。',
     '按负责人、输入、交付物、验收标准、需要我决定的问题列出计划。未授权时不调用其他成员，不假设已完成实验。'].join('\n')
 }
 return {positions,nextPosition,migrate,fields,cards,tiers,ranked,validate,prompt}
})()
if(typeof module!=='undefined')module.exports=skyloreProfiles
