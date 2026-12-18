// Deterministic, wholly synthetic Core-like read snapshots for API-08 prep.
// No real project IDs, no real user content, no secrets.
// Timestamps are fixed strings on 2026-12-17 (UTC).

const at = hhmm => `2026-12-17T${hhmm}:00.000Z`

function members(prefix) {
  return [
    { id: `${prefix}-project`, name: 'Project', role: 'project', provider: 'fixture' },
    { id: `${prefix}-delivery`, name: 'Delivery', role: 'delivery', provider: 'fixture' },
    { id: `${prefix}-review`, name: 'Review', role: 'review', provider: 'fixture' },
    { id: `${prefix}-api`, name: '接口工程师', role: 'worker', provider: 'fixture' },
    { id: `${prefix}-fe`, name: '前端工程师', role: 'worker', provider: 'fixture' },
    { id: `${prefix}-test`, name: '测试工程师', role: 'worker', provider: 'fixture' },
    { id: `${prefix}-ux`, name: '交互设计师', role: 'worker', provider: 'fixture' },
    { id: `${prefix}-eng`, name: '工程师', role: 'worker', provider: 'fixture' },
  ]
}

const step = (stepId, ownerId, title, state, updatedAt, extra = {}) =>
  ({ stepId, ownerId, title, state, updatedAt, reason: null, next: null, ...extra })

const attempt = (attemptId, stepId, memberId, status, extra = {}) =>
  ({ attemptId, stepId, memberId, sessionId: null, routeRev: 1, status,
    deliveryId: null, deliveryState: null, workerEpoch: 1, retryOf: null, reason: null,
    claimedAt: null, preparingAt: null, dispatchAt: null, finishedAt: null, ...extra })

const letter = (messageId, stepId, senderId, recipientIds, kind, text, createdAt, extra = {}) =>
  ({ messageId, stepId, senderId, recipientIds, kind, text, createdAt, readAt: null,
    deliveryId: 'del-' + messageId, ...extra })

const transfer = (id, stepId, type, fromName, toName, time, extra = {}) =>
  ({ id, stepId, status: 'recorded', type, fromName, toName, at: time, decidedAt: time, ...extra })

function atlas() {
  const id = x => `atlas-${x}`
  const tasks = [
    {
      taskId: 'a01c0de1', displayNo: 'T01', title: '任务列表与查询接口', phase: 'running',
      paused: false, planRev: 2, l2: true, caller: { ref: 'conv-atlas-1' }, updatedAt: at('10:42'),
      steps: [
        step('a01-start', id('project'), '发起任务', 'succeeded', at('09:52')),
        step('a01-split', id('delivery'), '拆分两项工作', 'succeeded', at('09:56')),
        step('a01-api', id('api'), '实现查询接口', 'running', at('10:40'),
          { branch: '接口', attemptId: 'att-a01-api-1', next: '已完成查询字段映射，分页校验仍在进行。' }),
        step('a01-list', id('fe'), '绘制任务列表', 'succeeded', at('10:00'),
          { branch: '列表', attemptId: 'att-a01-list-1' }),
        step('a01-submit', id('delivery'), '列表单独送审', 'succeeded', at('10:16'), { branch: '列表' }),
        step('a01-review1', id('review'), '缺少空状态', 'returned', at('10:21'),
          { branch: '列表', evidenceId: 'ev-a01-review1', submissionId: 'sub-a01-list-1', next: '无任务时列表为空白，需补充提示。' }),
        step('a01-fix', id('delivery'), '仅派发列表整改', 'succeeded', at('10:23'), { branch: '列表' }),
        step('a01-retry', id('fe'), '补齐空状态', 'succeeded', at('10:27'),
          { branch: '列表', attemptId: 'att-a01-retry-2', relatedStepId: 'a01-list' }),
        step('a01-again', id('delivery'), '列表再次送审', 'succeeded', at('10:39'), { branch: '列表' }),
        step('a01-review2', id('review'), '复核列表补差', 'waiting', at('10:42'),
          { branch: '列表', reason: 'awaiting_review', submissionId: 'sub-a01-list-2', next: '已收到送审记录，尚无复核结论。' }),
      ],
      attempts: [
        attempt('att-a01-api-1', 'a01-api', id('api'), 'running',
          { sessionId: 'sess-atlas-api', dispatchAt: at('10:01'), claimedAt: at('10:02') }),
        attempt('att-a01-list-1', 'a01-list', id('fe'), 'succeeded',
          { sessionId: 'sess-atlas-fe', dispatchAt: at('10:01'), claimedAt: at('10:02'), finishedAt: at('10:15') }),
        attempt('att-a01-retry-2', 'a01-retry', id('fe'), 'succeeded',
          { sessionId: 'sess-atlas-fe', dispatchAt: at('10:24'), claimedAt: at('10:25'), finishedAt: at('10:38') }),
      ],
      messages: [
        letter('msg-a01-start-split', 'a01-split', id('project'), [id('delivery')], 'handoff',
          '请分别跟踪任务列表和查询接口。', at('09:54'), { readAt: at('09:55'), sourceStepId: 'a01-start' }),
        letter('msg-a01-split-api', 'a01-api', id('delivery'), [id('api')], 'dispatch',
          '实现查询接口并校验分页。', at('09:58'), { readAt: at('10:00'), sourceStepId: 'a01-split' }),
        letter('msg-a01-split-list', 'a01-list', id('delivery'), [id('fe')], 'dispatch',
          '绘制任务列表并提交初稿。', at('09:59'), { readAt: at('10:00'), sourceStepId: 'a01-split' }),
        letter('msg-a01-list-submit', 'a01-submit', id('fe'), [id('delivery')], 'ack',
          '列表初稿已提交，可单独送审。', at('10:15'), { readAt: at('10:16'), sourceStepId: 'a01-list' }),
        letter('msg-a01-submit-review', 'a01-review1', id('delivery'), [id('review')], 'review_submit',
          '请核对列表初稿的各显示状态。', at('10:16'), { readAt: at('10:17'), sourceStepId: 'a01-submit' }),
        letter('msg-a01-review1-return', 'a01-fix', id('review'), [id('delivery')], 'review_result',
          '请补齐空状态，仅整改列表部分。', at('10:22'), { readAt: at('10:23'), sourceStepId: 'a01-review1' }),
        letter('msg-a01-fix-retry', 'a01-retry', id('delivery'), [id('fe')], 'dispatch',
          '沿用列表步骤补充空状态。', at('10:25'), { readAt: at('10:26'), sourceStepId: 'a01-fix' }),
        letter('msg-a01-retry-ack', 'a01-again', id('fe'), [id('delivery')], 'ack',
          '空状态及样例已补齐。', at('10:38'), { readAt: at('10:39'), sourceStepId: 'a01-retry' }),
        letter('msg-a01-again-review2', 'a01-review2', id('delivery'), [id('review')], 'review_submit',
          '请复核修订后的空状态。', at('10:40'), { readAt: null, sourceStepId: 'a01-again' }),
      ],
      transfers: [
        transfer('tr-a01-start', 'a01-split', 'handoff', 'Project', 'Delivery', at('09:54'), { sourceStepId: 'a01-start' }),
        transfer('tr-a01-split-api', 'a01-api', 'dispatch', 'Delivery', '接口工程师', at('09:58'), { sourceStepId: 'a01-split' }),
        transfer('tr-a01-split-list', 'a01-list', 'dispatch', 'Delivery', '前端工程师', at('09:59'), { sourceStepId: 'a01-split' }),
        transfer('tr-a01-submit1', 'a01-review1', 'review_submit', 'Delivery', 'Review', at('10:16'), { sourceStepId: 'a01-submit' }),
        transfer('tr-a01-return', 'a01-fix', 'review_result', 'Review', 'Delivery', at('10:22'), { sourceStepId: 'a01-review1' }),
        transfer('tr-a01-fix', 'a01-retry', 'dispatch', 'Delivery', '前端工程师', at('10:25'), { sourceStepId: 'a01-fix' }),
        transfer('tr-a01-submit2', 'a01-review2', 'review_submit', 'Delivery', 'Review', at('10:40'), { sourceStepId: 'a01-again' }),
      ],
      reviews: [
        { submissionId: 'sub-a01-list-1', stepId: 'a01-review1', verdict: 'returned', planRev: 2 },
        { submissionId: 'sub-a01-list-2', stepId: 'a01-review2', verdict: null, planRev: 3 },
      ],
      notices: [],
    },
    {
      taskId: 'a02c0de2', displayNo: 'T02', title: '实现报告导出', phase: 'waiting',
      paused: false, planRev: 1, l2: true, caller: { ref: 'conv-atlas-2' }, updatedAt: at('10:36'),
      steps: [
        step('a02-start', id('project'), '发起导出需求', 'succeeded', at('10:19')),
        step('a02-plan', id('delivery'), '分配导出步骤', 'succeeded', at('10:28')),
        step('a02-export', id('api'), '实现报告导出', 'queued', at('10:36'),
          { reason: 'binding_busy', next: '等待接口工程师完成当前任务，暂未记录开工。' }),
      ],
      attempts: [],
      messages: [
        letter('msg-a02-start-plan', 'a02-plan', id('project'), [id('delivery')], 'handoff',
          '请安排报告导出工作。', at('10:24'), { readAt: at('10:25'), sourceStepId: 'a02-start' }),
        letter('msg-a02-plan-export', 'a02-export', id('delivery'), [id('api')], 'dispatch',
          '查询接口完成后，请实现报告导出。', at('10:30'), { readAt: at('10:31'), sourceStepId: 'a02-plan' }),
      ],
      transfers: [
        transfer('tr-a02-start', 'a02-plan', 'handoff', 'Project', 'Delivery', at('10:24'), { sourceStepId: 'a02-start' }),
        transfer('tr-a02-plan', 'a02-export', 'dispatch', 'Delivery', '接口工程师', at('10:30'), { sourceStepId: 'a02-plan' }),
      ],
      reviews: [],
      notices: [],
    },
    {
      taskId: 'a03c0de3', displayNo: 'T03', title: '工作区索引迁移', phase: 'alert',
      paused: false, planRev: 1, l2: true, caller: { ref: 'conv-atlas-3' }, updatedAt: at('10:31'),
      steps: [
        step('a03-start', id('project'), '发起索引迁移', 'succeeded', at('09:25')),
        step('a03-plan', id('delivery'), '派发迁移', 'succeeded', at('09:30')),
        step('a03-migrate', id('api'), '执行索引迁移', 'succeeded', at('09:47'),
          { attemptId: 'att-a03-migrate-2' }),
        step('a03-handover', id('eng'), '复核迁移校验', 'blocked', at('10:31'),
          { reason: 'checksum_mismatch', next: '索引条目校验不一致，等待确认。', attemptId: 'att-a03-handover-3' }),
      ],
      attempts: [
        attempt('att-a03-migrate-1', 'a03-migrate', id('api'), 'failed',
          { reason: 'offline', dispatchAt: at('09:31'), claimedAt: at('09:32'), finishedAt: at('09:38') }),
        attempt('att-a03-migrate-2', 'a03-migrate', id('api'), 'succeeded',
          { retryOf: 'att-a03-migrate-1', dispatchAt: at('09:40'), claimedAt: at('09:41'), finishedAt: at('09:47') }),
        attempt('att-a03-handover-3', 'a03-handover', id('eng'), 'running',
          { dispatchAt: at('10:20'), claimedAt: at('10:22') }),
      ],
      messages: [
        letter('msg-a03-start-plan', 'a03-plan', id('project'), [id('delivery')], 'handoff',
          '请安排索引迁移。', at('09:26'), { readAt: at('09:27'), sourceStepId: 'a03-start' }),
        letter('msg-a03-plan-migrate', 'a03-migrate', id('delivery'), [id('api')], 'dispatch',
          '执行索引迁移。', at('09:31'), { readAt: at('09:32'), sourceStepId: 'a03-plan' }),
        letter('msg-a03-recovery', 'a03-migrate', id('api'), [id('delivery')], 'recovery',
          '连接恢复，迁移记录可读取。', at('09:46'), { readAt: at('09:47') }),
        letter('msg-a03-handover', 'a03-handover', id('delivery'), [id('eng')], 'handover',
          '工程师接续迁移并复核条目。', at('09:50'), { readAt: at('09:51') }),
        letter('msg-a03-intervention', 'a03-handover', 'user', [id('eng')], 'intervention',
          '用户要求优先核对校验差异。', at('10:28'), { readAt: at('10:29') }),
      ],
      transfers: [
        transfer('tr-a03-start', 'a03-plan', 'handoff', 'Project', 'Delivery', at('09:26'), { sourceStepId: 'a03-start' }),
        transfer('tr-a03-plan', 'a03-migrate', 'dispatch', 'Delivery', '接口工程师', at('09:31'), { sourceStepId: 'a03-plan' }),
        transfer('tr-a03-offline', 'a03-migrate', 'offline', '接口工程师', 'Delivery', at('09:38'),
          { special: true }),
        transfer('tr-a03-recovery', 'a03-migrate', 'recovery', '接口工程师', 'Delivery', at('09:46'),
          { special: true }),
        transfer('tr-a03-handover', 'a03-handover', 'handover', '接口工程师', '工程师', at('09:50'),
          { special: true, sourceStepId: 'a03-migrate' }),
        transfer('tr-a03-intervention', 'a03-handover', 'intervention', '用户', '工程师', at('10:28'),
          { special: true }),
      ],
      reviews: [],
      notices: [
        { noticeId: 'note-a03-alert', id: 'alert-a03', kind: 'system_notice', operation: 'alert',
          text: '索引条目校验不一致，缺少交接关联记录。', at: at('10:31'), taskId: 'a03c0de3', stepId: null },
      ],
    },
    {
      taskId: 'a04c0de4', displayNo: 'T04', title: '统一搜索快捷键', phase: 'delivered',
      paused: false, planRev: 1, l2: true, caller: { ref: 'conv-atlas-4' }, updatedAt: at('10:08'),
      result: '快捷键功能已交付并验收。',
      steps: [
        step('a04-start', id('project'), '确认方案', 'succeeded', at('08:40')),
        step('a04-plan', id('delivery'), '分配实现', 'succeeded', at('08:45')),
        step('a04-build', id('fe'), '绑定快捷键', 'succeeded', at('09:06'), { attemptId: 'att-a04-build-1' }),
        step('a04-submit', id('delivery'), '提交审核', 'succeeded', at('09:18')),
        step('a04-review', id('review'), '审核通过', 'succeeded', at('09:42'), { evidenceId: 'ev-a04-review', submissionId: 'sub-a04-1' }),
        step('a04-package', id('delivery'), '汇总交付', 'succeeded', at('10:00')),
        step('a04-end', id('project'), '接收交付', 'succeeded', at('10:08')),
      ],
      attempts: [
        attempt('att-a04-build-1', 'a04-build', id('fe'), 'succeeded',
          { sessionId: 'sess-atlas-fe-2', dispatchAt: at('08:46'), claimedAt: at('08:47'), finishedAt: at('09:05') }),
      ],
      messages: [
        letter('msg-a04-start-plan', 'a04-plan', id('project'), [id('delivery')], 'handoff',
          '执行已确认的快捷键方案。', at('08:44'), { readAt: at('08:45'), sourceStepId: 'a04-start' }),
        letter('msg-a04-plan-build', 'a04-build', id('delivery'), [id('fe')], 'dispatch',
          '实现搜索快捷键。', at('08:46'), { readAt: at('08:47'), sourceStepId: 'a04-plan' }),
        letter('msg-a04-build-submit', 'a04-submit', id('fe'), [id('delivery')], 'ack',
          '快捷键实现已完成。', at('09:07'), { readAt: at('09:08'), sourceStepId: 'a04-build' }),
        letter('msg-a04-submit-review', 'a04-review', id('delivery'), [id('review')], 'review_submit',
          '请核对键盘焦点。', at('09:19'), { readAt: at('09:20'), sourceStepId: 'a04-submit' }),
        letter('msg-a04-review-result', 'a04-review', id('review'), [id('delivery')], 'review_result',
          '键盘场景通过。', at('09:43'), { readAt: at('09:44') }),
        letter('msg-a04-review-package', 'a04-package', id('review'), [id('delivery')], 'review_result',
          '审核通过，可以汇总交付。', at('09:50'), { readAt: at('09:51'), sourceStepId: 'a04-review' }),
        letter('msg-a04-package-end', 'a04-end', id('delivery'), [id('project')], 'handoff',
          '提交快捷键功能及说明。', at('10:01'), { readAt: at('10:02'), sourceStepId: 'a04-package' }),
      ],
      transfers: [
        transfer('tr-a04-start', 'a04-plan', 'handoff', 'Project', 'Delivery', at('08:44'), { sourceStepId: 'a04-start' }),
        transfer('tr-a04-plan', 'a04-build', 'dispatch', 'Delivery', '前端工程师', at('08:46'), { sourceStepId: 'a04-plan' }),
        transfer('tr-a04-submit1', 'a04-submit', 'ack', '前端工程师', 'Delivery', at('09:07'), { sourceStepId: 'a04-build' }),
        transfer('tr-a04-submit2', 'a04-review', 'review_submit', 'Delivery', 'Review', at('09:19'), { sourceStepId: 'a04-submit' }),
        transfer('tr-a04-pass', 'a04-package', 'review_result', 'Review', 'Delivery', at('09:50'), { sourceStepId: 'a04-review' }),
        transfer('tr-a04-end', 'a04-end', 'handoff', 'Delivery', 'Project', at('10:01'), { sourceStepId: 'a04-package' }),
      ],
      reviews: [{ submissionId: 'sub-a04-1', stepId: 'a04-review', verdict: 'passed', planRev: 1 }],
      notices: [],
    },
    {
      taskId: 'a05c0de5', displayNo: 'T05', title: '校验空状态文案', phase: 'waiting',
      paused: false, planRev: 1, l2: true, caller: { ref: 'conv-atlas-5' }, updatedAt: at('10:14'),
      steps: [
        step('a05-start', id('project'), '发起文案校验', 'succeeded', at('10:05')),
        step('a05-plan', id('delivery'), '提交复核', 'succeeded', at('10:08')),
        step('a05-review', id('review'), '复核空状态文案', 'unknown', at('10:12'),
          { reason: 'evidence_missing', submissionId: 'sub-a05-1', next: '已送审，未读到复核结论或证据。' }),
        step('a05-order-only', id('delivery'), '整理后续说明', 'succeeded', at('10:14')),
      ],
      attempts: [],
      messages: [
        letter('msg-a05-start-plan', 'a05-plan', id('project'), [id('delivery')], 'handoff',
          '请安排空状态文案校验。', at('10:06'), { readAt: at('10:07'), sourceStepId: 'a05-start' }),
        letter('msg-a05-plan-review', 'a05-review', id('delivery'), [id('review')], 'review_submit',
          '请复核空状态文案。', at('10:10'), { readAt: at('10:11'), sourceStepId: 'a05-plan' }),
      ],
      transfers: [
        transfer('tr-a05-start', 'a05-plan', 'handoff', 'Project', 'Delivery', at('10:06'), { sourceStepId: 'a05-start' }),
        transfer('tr-a05-submit', 'a05-review', 'review_submit', 'Delivery', 'Review', at('10:10'), { sourceStepId: 'a05-plan' }),
      ],
      reviews: [{ submissionId: 'sub-a05-1', stepId: 'a05-review', verdict: null, planRev: 1 }],
      notices: [],
    },
    {
      taskId: 'a06c0de6', displayNo: 'T06', title: '补充导出样例', phase: 'waiting',
      paused: false, planRev: 1, l2: true, caller: { ref: 'conv-atlas-6' }, updatedAt: at('10:16'),
      steps: [
        step('a06-start', id('project'), '发起样例补充', 'succeeded', at('10:10')),
        step('a06-dispatch', id('delivery'), '派发样例补充', 'succeeded', at('10:15')),
        step('a06-work', id('fe'), '补充导出样例文件', 'queued', at('10:16'),
          { reason: 'no_receipt', next: '已发出派工，尚无回执。' }),
      ],
      attempts: [],
      messages: [
        letter('msg-a06-start-dispatch', 'a06-dispatch', id('project'), [id('delivery')], 'handoff',
          '请安排补充导出样例。', at('10:12'), { readAt: at('10:13'), sourceStepId: 'a06-start' }),
        letter('msg-a06-dispatch-work', 'a06-work', id('delivery'), [id('fe')], 'dispatch',
          '请补充导出样例文件。', at('10:16'), { readAt: null, sourceStepId: 'a06-dispatch' }),
      ],
      transfers: [
        transfer('tr-a06-start', 'a06-dispatch', 'handoff', 'Project', 'Delivery', at('10:12'), { sourceStepId: 'a06-start' }),
        transfer('tr-a06-dispatch', 'a06-work', 'dispatch', 'Delivery', '前端工程师', at('10:16'), { sourceStepId: 'a06-dispatch' }),
      ],
      reviews: [],
      notices: [],
    },
    {
      taskId: 'a07c0de7', displayNo: null, title: '同步偏好设置', phase: 'waiting',
      paused: false, planRev: 1, l2: true, updatedAt: at('09:43'),
      steps: [
        step('a07-start', id('project'), '发起任务', 'succeeded', at('09:15')),
        step('a07-partial', null, '同步偏好设置', 'queued', at('09:43'),
          { reason: null, next: null }),
      ],
      attempts: [],
      messages: [],
      transfers: [],
      reviews: [],
      notices: [],
    },
    {
      taskId: 'a08c0de8', displayNo: 'T08', title: '整理发布说明', phase: 'delivered',
      paused: false, planRev: 1, l2: true, caller: { ref: 'conv-atlas-8' }, updatedAt: at('10:05'),
      result: '发布说明已整理并交付。',
      steps: [
        step('a08-start', id('project'), '发起整理', 'succeeded', at('09:50')),
        step('a08-write', id('delivery'), '撰写发布说明', 'succeeded', at('10:00')),
        step('a08-end', id('project'), '接收说明', 'succeeded', at('10:05')),
      ],
      attempts: [],
      messages: [
        letter('msg-a08-start-write', 'a08-write', id('project'), [id('delivery')], 'handoff',
          '请整理发布说明。', at('09:51'), { readAt: at('09:52'), sourceStepId: 'a08-start' }),
        letter('msg-a08-write-end', 'a08-end', id('delivery'), [id('project')], 'handoff',
          '发布说明已整理完成。', at('10:01'), { readAt: at('10:02'), sourceStepId: 'a08-write' }),
      ],
      transfers: [
        transfer('tr-a08-start', 'a08-write', 'handoff', 'Project', 'Delivery', at('09:51'), { sourceStepId: 'a08-start' }),
        transfer('tr-a08-end', 'a08-end', 'handoff', 'Delivery', 'Project', at('10:01'), { sourceStepId: 'a08-write' }),
      ],
      reviews: [],
      notices: [],
    },
  ]
  return { projectId: 'demo-atlas', name: '星图工作台', members: members('atlas'), tasks }
}

function harbor() {
  const id = x => `harbor-${x}`
  const tasks = [
    {
      taskId: 'h01c0de1', displayNo: 'T01', title: '校订公开指南', phase: 'waiting',
      paused: false, planRev: 1, l2: true, caller: { ref: 'conv-harbor-1' }, updatedAt: at('11:03'),
      steps: [
        step('h01-start', id('project'), '发起校订', 'succeeded', at('10:40')),
        step('h01-assign', id('delivery'), '分配校订', 'succeeded', at('10:48')),
        step('h01-edit', id('ux'), '核对术语', 'queued', at('11:03'),
          { reason: 'waiting_resource', next: '等待新版术语表。' }),
      ],
      attempts: [],
      messages: [
        letter('msg-h01-start-assign', 'h01-assign', id('project'), [id('delivery')], 'handoff',
          '请安排港湾指南校订。', at('10:42'), { readAt: at('10:43'), sourceStepId: 'h01-start' }),
        letter('msg-h01-assign-edit', 'h01-edit', id('delivery'), [id('ux')], 'dispatch',
          '收到新版术语表后请核对指南。', at('10:50'), { readAt: at('10:51'), sourceStepId: 'h01-assign' }),
      ],
      transfers: [
        transfer('tr-h01-start', 'h01-assign', 'handoff', 'Project', 'Delivery', at('10:42'), { sourceStepId: 'h01-start' }),
        transfer('tr-h01-assign', 'h01-edit', 'dispatch', 'Delivery', '交互设计师', at('10:50'), { sourceStepId: 'h01-assign' }),
      ],
      reviews: [],
      notices: [],
    },
    {
      taskId: 'h02c0de2', displayNo: 'T02', title: '梳理术语表', phase: 'running',
      paused: false, planRev: 1, l2: true, caller: { ref: 'conv-harbor-2' }, updatedAt: at('11:00'),
      steps: [
        step('h02-start', id('project'), '发起术语梳理', 'succeeded', at('10:45')),
        step('h02-plan', id('delivery'), '派发术语梳理', 'succeeded', at('10:50')),
        step('h02-work', id('api'), '整理术语条目', 'running', at('11:00'),
          { attemptId: 'att-h02-work-1', next: '正在整理术语条目。' }),
      ],
      attempts: [
        attempt('att-h02-work-1', 'h02-work', id('api'), 'running',
          { sessionId: 'sess-harbor-api', dispatchAt: at('10:52'), claimedAt: at('10:53') }),
      ],
      messages: [
        letter('msg-h02-start-plan', 'h02-plan', id('project'), [id('delivery')], 'handoff',
          '请安排术语梳理。', at('10:46'), { readAt: at('10:47'), sourceStepId: 'h02-start' }),
        letter('msg-h02-plan-work', 'h02-work', id('delivery'), [id('api')], 'dispatch',
          '整理现有术语条目。', at('10:52'), { readAt: at('10:53'), sourceStepId: 'h02-plan' }),
      ],
      transfers: [
        transfer('tr-h02-start', 'h02-plan', 'handoff', 'Project', 'Delivery', at('10:46'), { sourceStepId: 'h02-start' }),
        transfer('tr-h02-plan', 'h02-work', 'dispatch', 'Delivery', '接口工程师', at('10:52'), { sourceStepId: 'h02-plan' }),
      ],
      reviews: [],
      notices: [],
    },
  ]
  return { projectId: 'demo-harbor', name: '港湾文档', members: members('harbor'), tasks }
}

// 68 tasks: status.read keeps only the last 60, so T01..T08 drop out of the summary.
function overflow() {
  const id = x => `over-${x}`
  const tasks = []
  for (let n = 1; n <= 68; n++) {
    const num = String(n).padStart(2, '0')
    const taskId = 'o' + String(n).padStart(7, '0')
    if (n === 1) {
      tasks.push({
        taskId, displayNo: 'T01', title: '长期运行索引任务', phase: 'running', paused: false,
        planRev: 1, l2: true, caller: { ref: 'conv-overflow-1' }, updatedAt: at('10:40'),
        steps: [
          step('o01-start', id('project'), '发起任务', 'succeeded', at('09:00')),
          step('o01-work', id('api'), '持续重建索引', 'running', at('10:40'),
            { attemptId: 'att-o01-work-1', next: '索引重建进行中。' }),
        ],
        attempts: [attempt('att-o01-work-1', 'o01-work', id('api'), 'running',
          { sessionId: 'sess-over-api', dispatchAt: at('09:02'), claimedAt: at('09:03') })],
        messages: [letter('msg-o01-start-work', 'o01-work', id('project'), [id('api')], 'dispatch',
          '请持续重建索引。', at('09:01'), { readAt: at('09:02'), sourceStepId: 'o01-start' })],
        transfers: [transfer('tr-o01', 'o01-work', 'dispatch', 'Project', '接口工程师', at('09:01'), { sourceStepId: 'o01-start' })],
        reviews: [], notices: [],
      })
      continue
    }
    const waiting = n === 60
    tasks.push({
      taskId, displayNo: 'T' + num, title: `归档任务 ${num}`,
      phase: waiting ? 'waiting' : 'delivered', paused: false, planRev: 1, l2: true,
      caller: { ref: `conv-overflow-${n}` }, updatedAt: at('10:00'),
      ...(waiting ? {} : { result: `归档任务 ${num} 已交付。` }),
      steps: [
        step(`o${num}-start`, id('project'), '发起归档', 'succeeded', at('09:30')),
        step(`o${num}-work`, waiting ? id('fe') : id('eng'), waiting ? '等待归档确认' : '完成归档',
          waiting ? 'queued' : 'succeeded', at('10:00'),
          waiting ? { reason: 'waiting_decision', next: '等待确认归档范围。' } : {}),
      ],
      attempts: [],
      messages: [],
      transfers: [],
      reviews: [],
      notices: [],
    })
  }
  return { projectId: 'demo-overflow', name: '归档项目', members: members('over'), tasks }
}

export function buildFixture() {
  return { projects: { 'demo-atlas': atlas(), 'demo-harbor': harbor(), 'demo-overflow': overflow() } }
}

export const FIXTURE_IDS = {
  atlas: {
    project: 'demo-atlas',
    t01: 'a01c0de1', t02: 'a02c0de2', t03: 'a03c0de3', t04: 'a04c0de4',
    t05: 'a05c0de5', t06: 'a06c0de6', t07: 'a07c0de7', t08: 'a08c0de8',
  },
  harbor: { project: 'demo-harbor', t01: 'h01c0de1', t02: 'h02c0de2' },
  overflow: { project: 'demo-overflow', t01: 'o0000001', total: 68, window: 60 },
}
