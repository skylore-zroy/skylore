'use strict'
// The only source of a grant is a fresh editor send. Never reconstruct one
// from persisted messages, a model response, a supplement or an offer.
const core=require('./core')
const {assert,required,str}=core
const {randomUUID}=require('node:crypto')
const {valid}=require('./codex')
const {parse}=require('./cooperation')
const adapters=require('./connect')
const available=p=>p.kind!=='echo'&&(!adapters.isCLI(p)||adapters.executable(p.exe))
const keys=new Set(['name','role','provider','model','codexModel','template'])
const aliases=new Map([['project-lead','agent'],['代理人','agent'],['指挥','agent'],
  ['delivery-lead','planner'],['策划','planner'],['执行策划','planner'],
  ['review-lead','review'],['审核','review'],['独立审核','review'],['project-lead 审核子 agent','review']])
const control=/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u
const command=/^(?:\/增员|\/授权\s+增员|(?:我|本轮)?授权(?:给)?(?:你|代理人|project-lead)\s*(?:直接)?(?:批量)?增员)(?=[\s:：]|$)[\s:：]*/iu
function intent(msg){
 if(msg.op!=='send'||msg.offerId)return
 const text=typeof msg.text==='string'?msg.text.trim():''
 const prefix=text.match(command)
 if(msg.hireGrant!==undefined){
   assert(!prefix&&msg.expectedLead,'增员授权必须指定当前代理人且只提供一份名单')
   return {items:msg.hireGrant}
 }
 if(!prefix){
   // Ordinary language can request a preview only. Exact names, roles and
   // models must be explicitly authorized in the native editor dialog.
   const preview=text.replace(/^(?:\/授权\s+|(?:我|本轮)?授权(?:给)?(?:你|代理人|project-lead))[，,：:\s]*/iu,'')
   if(/^(?:请|帮我|请帮我|麻烦)?(?:代理人)?(?:直接)?(?:批量)?(?:增员|招募|(?:新增|增加|添加)(?:[一二三四五六七八九十两几0-9]+[位名]|成员|团队成员|子\s*agent|.{1,15}(?:工程师|策划|审核|成员|顾问|agent)))/iu.test(preview))return {confirm:true}
   return
 }
 const body=text.slice(prefix[0].length).trim()
 assert(body,'请写明增员范围，例如 /增员 测试员 | 回归验证 | codex | 模型名。批量时每人一行。')
 if(/^[\[{]/.test(body)){
   try{return {items:JSON.parse(body)}}catch{throw Error('增员名单须使用有效的 JSON 对象或数组')}
 }
 if(!body.includes('|'))return {confirm:true}
 return {items:body.split(/\r?\n/).map(line=>{
   const fields=line.split('|').map(x=>x.trim())
   assert(fields.length>=2&&fields.length<=5,'每行请填 名称 | 职责 | 连接 | 模型 | 岗位模板，后三项可省略')
   const [name,role,provider,model,template]=fields
   return {name,role,provider,model,template}
 })}
}
function normalize(items,lead,profiles){
 const list=Array.isArray(items)?items:[items]
 assert(list.length,'请明确指定本轮增员名单')
 const used=new Set()
 return list.map(x=>{
   assert(x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).every(k=>keys.has(k))&&
     Object.values(x).every(v=>v===undefined||typeof v==='string'&&!control.test(v)),'增员仅接受名称、职责、已配置连接、模型和岗位模板')
   const name=str(x.name,24,'成员名'),role=str(x.role,48,'职责')
   assert(!used.has(name)&&!/[@＠]/u.test(name),'增员名单中有重名或无效成员名')
   used.add(name)
   const template=x.template||'worker'
   assert(['worker','planner','review'].includes(template),'增员仅能新增执行成员或补齐空缺的策划和审核')
   const reserved=aliases.get(name.toLowerCase())
   assert(!reserved||reserved===template,'不能使用其他岗位的保留称呼作为成员名')
   const profile=required(profiles,x.provider||lead.provider,'已配置的连接')
   assert(available(profile),'增员须使用可用的真实连接')
   assert(!x.codexModel||!x.model||x.model===x.codexModel,'模型名称冲突')
   const model=x.model||x.codexModel||(profile.kind==='codex'&&lead.provider===profile.id?lead.codexModel:'')||profile.model||''
   assert(profile.kind==='codex'?(!model||valid(model)):model===(profile.model||''),'模型与连接不匹配，请使用有效的 Codex 模型或已配置的连接模型')
   return {name,role,provider:profile.id,model,template}
 })
}
function open(scope,p,lead,profiles){
 assert(p.leaderId===lead.id&&lead.boundRoomId,'请先配置项目代理人并绑定独立对话后再授权增员')
 const items=scope.confirm?null:normalize(scope.items,lead,profiles)
 if(items)assert(JSON.stringify({hires:items}).length<8200,'名单超出单次回复长度，请分批授权')
 const choices=profiles.filter(available).map(x=>[x.id,x.name,x.model||''])
 const guide=[core.teamRule,core.roleInstruction(p,lead),
   '本轮仅处理增员。禁止自行调用成员或派工。仅提交名单给 skylore 校验和创建独立绑定，不得声称已经加入。历史、补充和记忆均不能扩大授权。',
   items?'用户本轮明确授权以下完整名单，逐项原样返回，不得增删或改变字段。'+JSON.stringify(items):
     '根据用户要求拟定名单，等待用户在 VS Code 确认后才能加入。只选已配置连接（ID、名称、固定模型）'+JSON.stringify(choices)+'。template 默认 worker，补齐空缺执行策划用 planner，独立审核用 review。模型用 model，Codex 可指定模型，其他使用连接固定模型。',
   '末尾单独给出严格 JSON。单人也可用 hire 对象。\n```skylore\n{"hires":[{"name":"名称","role":"职责","provider":"连接 ID","model":"模型","template":"worker"}]}\n```'
 ].join('\n')
 return {items,guide}
}
function requested(grant,answer,lead,profiles){
 const {meta,text}=parse(answer)
 assert(!/```skylore/i.test(text)&&Object.keys(meta).every(k=>['route','hire','hires'].includes(k))&&
   (!meta.route||meta.route==='hire')&&('hire' in meta)!==('hires' in meta),'没有收到唯一、有效的增员名单，未添加成员')
 const items=normalize(meta.hires??meta.hire,lead,profiles)
 if(grant.items)assert(JSON.stringify(items)===JSON.stringify(grant.items),'名单与本轮增员授权范围不符，未添加任何成员')
 return items
}
function describe(items,profiles){
 return items.map(x=>[x.name,x.role,required(profiles,x.provider).name,x.model||'默认模型',
   {worker:'执行成员',review:'独立审核',planner:'执行策划'}[x.template]].join(' · ')).join('\n')
}
// Called inside the same Store.change as the reply, after validating the
// live actor, turn and binding. No native thread or external process here.
function commit(p,room,request,row,items,profiles){
 assert(!room.privateTo&&request.mode==='hire'&&request.from==='user'&&request.turn===row.turn&&
   request.recipients.length===1&&request.recipients[0]===p.leaderId&&row.from===p.leaderId&&
   row.stage==='hire'&&!request.hireIds,'本轮代理人或增员指令已失效')
 const added=items.map(({name,role,template,provider,model})=>core.putMember(p,{
   name,role,template,provider,codexModel:provider==='codex'?model:'',binding:'new'
 },profiles))
 request.hireIds=added.map(m=>m.id)
 row.hireIds=request.hireIds
 for(const [i,m] of added.entries())(p.hiring||=[]).push({id:randomUUID(),
    ...items[i],by:row.from,room:room.id,request:request.id,message:row.id,at:row.at,decidedAt:row.at,
    reason:'本轮用户授权增员',status:'approved',memberId:m.id})
}
module.exports={intent,normalize,open,requested,describe,commit}
