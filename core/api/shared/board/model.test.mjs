import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { projectModel } from './model.mjs'

const projects=()=>JSON.parse(readFileSync(new URL('../../contract/samples.json',import.meta.url))).projects
const task=p=>projectModel(p).tasks[0]

test('ProjectView 只读，摘要、步骤与尝试按各自层级计数',()=>{
  const [atlas,harbor,recorded]=projects(), before=structuredClone(atlas)
  const [a,b,c]=projectModel(atlas).tasks
  assert.equal(a.counts,'1 项执行中 · 1 项待复核')
  assert.match(a.owners,/Review · 待复核/)
  assert.equal(b.counts,'1 项等待')
  assert.doesNotMatch(b.reasons,/T01/)
  assert.equal(c.number,'编号待核实 · item-003')
  assert.deepEqual(atlas,before)
  assert.equal(task(harbor).id,a.id)
  assert.notEqual(task(harbor).title,a.title)
  assert.equal(task(harbor).edges.length,0)
  const r=task(recorded)
  assert.equal(r.phase,'待交付')
  assert.equal(r.steps.find(s=>s.data.kind==='work').attempts.length,2)
  assert.equal(r.steps.filter(s=>s.data.kind==='review').length,2)
  assert.ok(r.reviews.every(v=>!v.stepId))
})

test('仅同任务信件与明确端点可绘线，孤立记录、冲突与计划缺证据时不猜测',()=>{
  const [p]=projects(), t=p.tasks[0], first=t.links[0]
  assert.equal(task(p).edges[0].source,'m:m1')
  assert.equal(task(p).edges[0].special,true)
  for (const alteration of [
    t=>t.letters[0].to='d', t=>t.letters[0].from=null, t=>t.letters[0].stepId='api',
    t=>t.letters[0].taskId='other', t=>t.links[0].projectId='harbor',
    t=>t.letters.push({...t.letters[0],from:'p'}), t=>t.links.push({...first,id:'conflict'}),
    t=>t.links[0].fromStepId='api', t=>t.links[0].toStepId='missing',
    t=>t.links=[], t=>t.letters=[]
  ]) {
    const q=structuredClone(p)
    alteration(q.tasks[0])
    assert.equal(task(q).edges.length,0,alteration.toString())
  }
  t.letters[0].from='a'
  first.fromStepId='api'
  assert.equal(task(p).edges[0].source,'s:api')
  assert.equal(task(p).nodes.filter(n=>n.type==='letter').length,0)
  t.links=[]
  assert.equal(task(p).nodes.find(n=>n.type==='letter').link,undefined)
})

test('超过 60 条、缺编号、重排序和未知状态',()=>{
  const [p]=projects()
  const source=p.tasks[1]
  p.tasks=Array.from({length:68},(_,i)=>({...structuredClone(source),taskId:'task-'+i,
    displayNo:i<2?null:'T'+String(i+1).padStart(2,'0')}))
  p.tasks[0].state='running'
  p.tasks[0].steps[0].state='running'
  p.tasks[1].state='unrecognized'
  p.tasks[1].steps[0].state='unrecognized'
  const a=projectModel(p)
  assert.equal(a.tasks.length,68)
  assert.equal(a.byId.get('task-0').theme,'neutral')
  assert.equal(a.byId.get('task-0').counts,'1 项执行中')
  assert.equal(a.byId.get('task-1').state,'unknown')
  assert.equal(a.byId.get('task-1').counts,'1 项未知')
  assert.equal(a.byId.get('task-2').theme,'cyan')
  assert.equal(a.byId.get('task-67').theme,'cyan')
  p.tasks.reverse()
  assert.deepEqual(projectModel(p).tasks,a.tasks)
})

test('停用、等待开工和其他分支异常不会误判执行',()=>{
  const [p]=projects(), t=p.tasks[0]
  t.paused=true
  assert.ok(!task(p).steps.some(n=>n.state==='running'))
  t.paused=false
  t.steps.find(s=>s.stepId==='pending').state='starting'
  assert.equal(task(p).counts,'1 项执行中 · 1 项等待')
  t.steps.find(s=>s.stepId==='pending').state='failed'
  t.state='attention'
  assert.equal(task(p).counts,'1 项执行中 · 1 项需关注')
  t.steps.find(s=>s.stepId==='api').updatedAt=null
  assert.equal(task(p).nodes.at(-1).at,null)
  assert.throws(()=>projectModel({schema:'other'}),/INVALID_PROJECT_VIEW/)
})

test('取消和跳过的步骤不能汇总为已完成',()=>{
  const [p]=projects()
  const t=p.tasks[1]
  p.tasks=[t]
  t.state='ended'
  t.phase='cancelled'
  t.steps[0].state='cancelled'
  assert.equal(task(p).counts,'1 项已结束')
  assert.equal(task(p).steps[0].label,'已取消')
  t.steps[0].state='skipped'
  assert.equal(task(p).counts,'1 项已结束')
  assert.equal(task(p).steps[0].label,'已跳过')
})
