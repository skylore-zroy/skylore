'use strict'

// Advisory only. Compare declared roles and the current plan, never member
// memories, private instructions or tool access. Names are only display labels.
const {secret}=require('../l0/state-files')
const words=new Intl.Segmenter('zh',{granularity:'word'})
const generic=new Set((
  '负责 工程 工程师 技术 研发 开发 成员 人员 同事 专家 专员 顾问 架构师 助理 岗位 团队 项目 资深 高级 初级 中级 专业 软件 系统 模块 '+
  '设计 实现 支持 维护 工作 协作 执行 任务 相关 新增 参与 管理 处理 修复 完成 编写 编程 功能 建设 提供 核对 主要 进行 以及 其他 通用 '+
  'the with for and of on to all responsible general senior junior lead team project software engineer engineers engineering developer developers '+
  'development develop specialist member assistant expert agent design implementation implement support maintenance manager maintain build update'
).split(' '))
const aliases=[
  ['项目决策',/项目负责人|项目决策|需求确认|\bproject (?:lead|manager)\b/g],
  ['交付调度',/交付调度|任务调度|执行策划|\bdelivery lead\b/g],
  ['审核',/独立审核|审核|评审|复核|\b(?:code )?review(?:er|s)?\b/g],
  ['前端',/前端|\bfront[ -]?end\b/g],
  ['后端',/后端|服务端|\b(?:back[ -]?end|server[ -]?side)\b/g],
  ['接口',/接口|\b(?:apis?|interfaces?)\b/g],
  ['测试',/测试|质量保障|\b(?:qa|test(?:s|er|ing)?|quality assurance)\b/g],
  ['数据库',/数据库|\b(?:databases?|db)\b/g],
  ['部署',/部署|\bdeploy(?:ment|ing)?\b/g],
  ['运维',/运维|\bdevops\b/g],
  ['算法',/算法|\balgorithms?\b/g],
  ['安全',/安全|\bsecurity\b/g],
  ['文档',/文档|\b(?:docs|documentation)\b/g],
  ['组件',/组件|\bcomponents?\b/g]
]
function clean(x) {
  if(typeof x!=='string')return ''
  const normalized=x.normalize('NFKC')
  if(secret.test(normalized))return ''
  return normalized.replace(/[\s\u0000-\u001f\u007f<>\u202a-\u202e\u2066-\u2069`]+/gu,' ').trim()
}
function areas(text) {
  const out=new Set()
  let rest=clean(text).toLowerCase().slice(0,512)
    .replace(/(?:不负责|不涉及|不包含|不做|排除|\b(?:not|except|excluding|without)\b)[^,;。]*/gu,' ')
  for(const [label,re] of aliases)rest=rest.replace(re,()=>{out.add(label);return ' '})
  for(const {segment,isWordLike} of words.segment(rest)){
    if(isWordLike&&segment.length>=2&&segment.length<=24&&!generic.has(segment)&&/\p{L}/u.test(segment))
      out.add(segment)
  }
  return out
}

function assess(p,candidate,t) {
  const roster=new Map(p.members.map(m=>[m.id,{name:clean(m.name).slice(0,24)||'现有成员',areas:areas(m.role)}]))
  const gaps=[],occupied=new Set()
  for(const [seat,assigned,label,area] of [
    [p.leaderId,t?.roles?.agentId,'Project','项目决策'],
    [p.plannerId,t?.roles?.plannerId,'Delivery','交付调度'],
    [p.reviewerId,t?.roles?.reviewerId,'独立审核','审核']
  ]){
    if(!seat||!roster.has(seat)||occupied.has(seat)||assigned&&assigned!==seat)
      gaps.push(label+' 负责人待确认')
    else {occupied.add(seat);roster.get(seat).areas.add(area)}
  }
  const latest=t?.planHistory?.at(-1)
  if(latest&&latest.planRev===t.planRev){
    for(const step of latest.stepRequirements||[]){
      const owner=roster.get(step.ownerId)
      if(owner)for(const term of areas(step.assignment))owner.areas.add(term)
    }
  }
  const proposed=areas(candidate?.role),overlaps=[]
  for(const [memberId,member] of roster){
    const shared=[...proposed].filter(x=>member.areas.has(x))
    if(shared.length)overlaps.push({memberId,name:member.name,areas:shared.slice(0,4)})
  }
  overlaps.sort((a,b)=>b.areas.length-a.areas.length)
  // Only explicit domains may suggest missing coverage. A keyword miss is
  // a question for the team, not evidence that a position must be created.
  for(const domain of new Set(t?.domains||[])){
    const terms=[...areas(domain)]
    if(!terms.length||[...roster.values()].some(m=>terms.every(x=>m.areas.has(x))))continue
    const match=terms.every(x=>proposed.has(x))
    gaps.push('「'+clean(domain).slice(0,32)+'」分工待确认'+(match?'，拟增职责可覆盖':''))
    if(gaps.length>=6)break
  }
  const top=overlaps[0]
  const handoff=top?.areas.includes('审核')?'建议明确审核范围，实施与独立审核分开。':
    top?'建议划分双方的维护范围，约定交接产物和验收人。':
      '建议明确交付物、接收人和验收条件。'
  const shared=top?'与「'+top.name+'」在'+top.areas.slice(0,2).join('、')+'方面可能重合'+
    (overlaps.length>1?'，另涉及 '+(overlaps.length-1)+' 人':'')+'。':
    proposed.size?'名录中未发现明确重合。':'职责描述较宽，建议补充工作对象。'
  const summary=(shared+(gaps.length?gaps[0]+'。':'')+handoff).slice(0,180)
  return {summary,overlaps:overlaps.slice(0,6),gaps,handoff}
}
module.exports={assess}
