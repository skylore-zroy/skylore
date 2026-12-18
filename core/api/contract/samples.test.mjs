import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const load = name => JSON.parse(readFileSync(new URL(name, import.meta.url)))
const sample = load('samples.json')
const reads = load('reads.json')
const distinct = (rows,key) => {
  assert.ok(rows.every(r=>typeof r[key] === 'string' && r[key]))
  assert.equal(new Set(rows.map(r=>r[key])).size, rows.length)
}
const iso = s => s === null || new Date(s).toISOString() === s
const byId = (rows,key,id) => rows.find(r=>r[key]===id)

test('project boundaries, nullable numbers, mixed states, no accidental wire metadata', () => {
  assert.equal(sample.schema,'skylore-board-samples/v1')
  distinct(sample.projects,'projectId')
  const seen=new Set()
  for(const p of sample.projects){
    assert.equal(p.schema,'skylore-board/v1')
    distinct(p.tasks,'taskId')
    distinct(p.members,'id')
    assert.ok(iso(p.syncedAt))
    for(const t of p.tasks){
      seen.add(t.state)
      assert.ok(t.displayNo===null || /^T\d{2,}$/.test(t.displayNo))
      assert.ok(iso(t.updatedAt))
      for(const [field,key] of Object.entries({steps:'stepId',attempts:'attemptId',reviews:'submissionId',
        letters:'messageId',links:'id',events:'eventId'}))distinct(t[field],key)
      for(const s of t.steps){
        assert.ok(!s.ownerId || byId(p.members,'id',s.ownerId))
        assert.ok(iso(s.updatedAt))
        if(s.attemptId)assert.equal(byId(t.attempts,'attemptId',s.attemptId)?.stepId,s.stepId)
      }
      for(const a of t.attempts){
        assert.ok(byId(t.steps,'stepId',a.stepId))
        if(a.retryOf)assert.equal(byId(t.attempts,'attemptId',a.retryOf)?.stepId,a.stepId)
        assert.ok([a.claimedAt,a.dispatchAt,a.finishedAt].every(iso))
      }
      for(const e of t.events){
        assert.ok(iso(e.at))
        assert.ok(!e.stepId||byId(t.steps,'stepId',e.stepId))
        if(e.attemptId)assert.equal(byId(t.attempts,'attemptId',e.attemptId)?.stepId,e.stepId)
      }
    }
  }
  assert.deepEqual(seen,new Set(['running','waiting','ended','attention','unknown']))
  const [a,b]=sample.projects.map(p=>p.tasks[0])
  assert.equal(a.displayNo,b.displayNo)
  assert.equal(a.taskId,b.taskId)
  assert.notEqual(a.title,b.title)
  assert.ok(sample.projects.some(p=>p.tasks.some(t=>t.displayNo===null)))
  assert.doesNotMatch(JSON.stringify(sample),/"(auth|root|secret|caller|ref|sessionId|bindingRev|viewId|workerEpoch|allowedActions|projectRequests|resultHash|raw|messages)"\s*:/)
})

test('links have message evidence, no sender step inferred, no verdict attached by order', () => {
  for(const p of sample.projects)for(const t of p.tasks){
    for(const l of t.letters)assert.ok(iso(l.createdAt)&&iso(l.readAt))
    for(const link of t.links){
      const l=byId(t.letters,'messageId',link.messageId)
      assert.ok(l&&l.from&&l.to)
      assert.equal(l.stepId,link.toStepId)
      assert.equal(byId(t.steps,'stepId',l.stepId)?.ownerId,l.to)
      assert.equal(link.fromStepId,null)
    }
    assert.ok(t.reviews.every(r=>r.stepId===null))
  }
  const [a,b]=sample.projects
  const [active,waiting,alert]=a.tasks
  assert.equal(active.steps.filter(s=>s.state==='running').length,1)
  assert.equal(active.steps.filter(s=>s.kind==='review'&&s.state==='queued').length,1)
  assert.equal(waiting.steps[0].reason,'binding_busy')
  assert.equal(waiting.steps[0].ownerId,active.steps.find(s=>s.state==='running').ownerId)
  assert.equal(waiting.attempts.length,0)
  assert.equal(alert.letters[0].readAt,null)
  assert.equal(alert.attempts[1].status,'unknown')
  assert.ok(alert.events.some(e=>e.stepId===null))
  assert.ok(b.tasks[0].steps[0].updatedAt<b.tasks[0].steps[1].updatedAt)
  assert.equal(b.tasks[0].links.length,0)
  assert.equal(b.tasks[1].reviews[0].verdict,null)
})

test('captured Core replies and the paired UI sample retain identical IDs and facts', () => {
  assert.equal(reads.schema,'skylore-board-reads/v1')
  assert.deepEqual(Object.keys(reads).sort(),['schema','status.read','events.subscribe','progress.read','task.read','l2.read','l2.mine'].sort())
  const row=reads['status.read'].projects[0]
  const p=byId(sample.projects,'projectId',row.projectId)
  const t=byId(p.tasks,'taskId',reads['task.read'].taskId)
  assert.equal(reads['events.subscribe'].projects[0].projectRev,row.projectRev)
  assert.equal(t.displayNo,reads['l2.mine'].tasks[0].displayNo)
  assert.equal(t.phase,reads['task.read'].phase)
  assert.equal(t.result,reads['task.read'].result)
  assert.deepEqual(t.steps.map(s=>s.stepId),reads['progress.read'].items[0].steps.map(s=>s.stepId))
  assert.deepEqual(t.attempts.map(a=>a.attemptId),reads['task.read'].attempts.map(a=>a.attemptId))
  const work=t.steps.find(s=>s.kind==='work')
  const attempts=t.attempts.filter(a=>a.stepId===work.stepId)
  assert.equal(attempts.length,2)
  assert.equal(attempts[1].retryOf,null)
  assert.deepEqual(t.reviews.map(({stepId,...r})=>r),reads['task.read'].reviews)
  assert.deepEqual(t.reviews.map(r=>r.verdict),['revise','pass'])
  assert.deepEqual(t.letters.map(l=>l.messageId),reads['l2.read'].letters.map(l=>l.id))
  assert.deepEqual(t.letters.map(l=>Date.parse(l.readAt)),reads['l2.read'].letters.map(l=>l.readAt))
})
