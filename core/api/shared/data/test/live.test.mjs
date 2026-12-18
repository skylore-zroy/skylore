import test from 'node:test'
import assert from 'node:assert/strict'
import { summary,detail } from '../project.mjs'
import { projectModel } from '../../board/model.mjs'
function sample({proof='now',paused=false,attempt='now',status='starting'}={}) {
  const view={schema:'skylore-board/v1',connection:'ready',gaps:[],projectId:'p',members:[{id:'m',name:'工程师'}]}
  const active=[{taskId:'t',stepId:'s',attemptId:'now',memberId:'m',state:'sent',lastProgressAt:100}]
  const item={taskId:'t',title:'test',phase:'executing',steps:[
    {stepId:'s',ownerId:'m',state:status,reason:'starting',nativeActivity:{attemptId:proof,at:101}},
    {stepId:'next',ownerId:'m',state:'waiting_dependency',reason:'needs_result'}]}
  const task=summary(view,'t','T02',item,{paused},active)
  const initial=task.state
  detail(view,task,{paused,steps:[{stepId:'s',memberId:'m',state:status,attemptId:attempt}],
    attempts:[{attemptId:attempt,memberId:'m',stepId:'s',status,deliveryState:'sent'}]},[],active,item)
  view.tasks=[task]
  return {initial,task,rendered:projectModel(view).tasks[0]}
}
test('目录、流程和当前执行人按同一轮原生活动显示，前置等待不混入执行',()=>{
  const {initial,task,rendered}=sample()
  assert.equal(initial,'running')
  assert.equal(task.state,'running')
  assert.equal(task.steps[0].state,'starting')
  assert.equal(task.attempts[0].deliveryState,'sent')
  assert.equal(rendered.active[0].state,'running')
  assert.equal(rendered.active[1].state,'waiting')
  assert.match(rendered.counts,/1 项执行中 · 1 项等待/)
})
test('旧尝试、暂停、单纯已派发和冲突不当作开工，异常仍优先',()=>{
  assert.equal(sample({proof:'earlier'}).rendered.label,'已派发')
  assert.equal(sample({attempt:'different'}).task.state,'waiting')
  assert.equal(sample({paused:true}).rendered.state,'waiting')
  assert.equal(sample({status:'reconciling'}).rendered.state,'alert')
})

test('被过滤的发起消息只使用公开岗位和步骤类型作标题',()=>{
  const {task}=sample()
  const row=task.steps[0]
  Object.assign(row,{kind:'brief',source:'caller',title:null})
  const model=projectModel({schema:'skylore-board/v1',connection:'ready',gaps:[],projectId:'p',members:[],tasks:[task]})
  assert.equal(model.tasks[0].stepMap.get(row.stepId).title,'Project 发起任务')
})
