import assert from 'node:assert/strict'
import test from 'node:test'
import {createTeamMap} from './architecture.mjs'
import {projectModel} from './model.mjs'
import {summary,detail} from '../data/project.mjs'
function sample({state='running',connection='ready',paused=false,swap=false,review,submitted=false,consult,wrongSource=false}={}){
  const members=['agent','planner','review','worker','worker'].map((position,i)=>({id:'m'+i,position,name:'成员'+i}))
  const view={schema:'skylore-board/v1',connection,gaps:[],projectId:'p',members}
  const item={taskId:'t',planRev:1,title:'检查',phase:'executing',steps:[{stepId:'s',ownerId:'m3',state}]}
  const boardDetail={members:members.map(m=>m.id),agentId:swap?'m3':'m0',plannerId:'m1',reviewerId:'m2',
    keys:[{stepId:'s',key:'S1',approved:true}],routes:[
      {from:'m1',to:'m3',stepId:'s',at:1000,kind:'assign'},
      {from:'unknown',to:'m3',stepId:'s',at:1000,kind:'assign'}],
    messages:[{from:'m3',to:['m1'],kind:'progress',stepId:'s',at:1100,text:'开始核对'},
      {from:'m4',to:['m1'],kind:'progress',stepId:'s',at:1100,text:'错人'},
      {from:'m3',to:['m1'],kind:'progress',stepId:'other',at:1100,text:'错任务'},
      {from:'m3',to:['m1'],kind:'progress',stepId:'s',at:1100,text:'api_key=fake'}]}
  const steps=[{stepId:'s',memberId:'m3',kind:'work',state}]
  if(review){
    steps.push({stepId:'r',memberId:'m2',kind:'review',state:review})
    boardDetail.checkpoints=[{stepId:'r',sourceStepId:wrongSource?'wrong':'s',direct:true,stage:'item',submitted,verdict:'pass'}]
  }
  if(consult){
    members[4].position='advisor'
    steps.push({stepId:'c',memberId:'m4',kind:'l2Advisor',state:consult})
    boardDetail.routes.push({from:'m0',to:'m4',stepId:'c',kind:'consult',at:1200,replyAt:1250})
    boardDetail.messages.push({from:'m0',to:['m4'],stepId:'c',kind:'mail',at:1200,text:'方案咨询'},
      {from:'m4',to:['m0'],stepId:'c',kind:'answer',at:1250,text:'复用接口'})
  }
  const t=summary(view,'t','T01',item,{paused},[])
  detail(view,t,{taskId:'t',planRev:1,steps,boardDetail},[],[],item)
  view.tasks=[t]
  const model=projectModel(view)
  const map=createTeamMap({h:String,icon:()=>'',date:String,identity:()=>'',flag:()=>'',getModel:()=>model,ready:()=>connection==='ready',animated:()=>true,refresh:()=>{},byId:()=>model.tasks[0]})
  return {map,t:model.tasks[0]}
}
test('架构图仅点亮当前任务执行者，默认收起无关成员',()=>{
  const {map,t}=sample()
  assert.equal(map.layout(t).lines.length,1)
  assert.match(map.map(t),/seat-worker lit/)
  assert.doesNotMatch(map.map(t),/data-person="m4"/)
  map.toggle(t.id)
  assert.match(map.map(t),/data-person="m4"/)
  assert.match(map.map(t),/<b>0<\/b> \/ 1 项已通过/)
  for(const params of [{state:'queued'},{connection:'stale'},{paused:true},{state:'succeeded'}]){
    const {map,t}=sample(params)
    assert.doesNotMatch(map.map(t),/seat-worker lit/)
    assert.equal(map.layout(t).lines.length,0)
  }
})
test('已绑定审核人不代表已送审，已送审也不代表已开工',()=>{
  for(const [review,submitted,expected] of [['waiting_dependency',false,'已预约'],['queued',true,'待审核'],
    ['running',true,'审核中'],['succeeded',true,'已通过']]){
    const {map,t}=sample({review,submitted})
    const html=map.map(t)
    assert.equal(map.layout(t).checks[0].status,expected)
    assert.equal(html.includes('seat-review lit'),review==='running')
    assert.match(map.conversation(t,'m2','r'),/成员3 · 直送审核 · S1/)
  }
  for(const opts of [{wrongSource:true},{paused:true},{connection:'stale'}]){
    const {map,t}=sample({review:'waiting_dependency',...opts})
    assert.doesNotMatch(map.map(t),/已预约|seat-review lit/)
  }
})
test('顾问单独显示，直接回执回到原 Project，点击问答只看对应步骤',()=>{
  const {map,t}=sample({consult:'succeeded',state:'succeeded'})
  assert.match(map.map(t),/seat-advisor/)
  assert.deepEqual(map.layout(t).chats.map(e=>[e.from,e.to,e.kind]),[['m4','m0','reply'],['m0','m4','consult']])
  const html=map.conversation(t,'m0','c')
  assert.match(html,/方案咨询/)
  assert.match(html,/复用接口/)
  assert.doesNotMatch(html,/开始核对/)
  const live=sample({consult:'running'})
  assert.match(live.map.map(live.t),/seat-advisor lit/)
  assert.equal(live.map.layout(live.t).chats.length,1)
})
test('对话仅显示收发相关的本任务消息，角色冲突不接入扩展内容',()=>{
  const {map,t}=sample()
  for(const id of ['m3','m1']){
    const html=map.conversation(t,id)
    assert.match(html,/开始核对/)
    assert.doesNotMatch(html,/错人|错任务|fake/)
  }
  assert.doesNotMatch(map.conversation(t,'m2'),/开始核对/)
  assert.equal(sample({swap:true}).t.raw.team,undefined)
})
