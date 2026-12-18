/** API-02. Runtime surfaces consume one selected ProjectView at a time. */
export type Id = string
export type Instant = string // ISO 8601 UTC, never a raw millisecond number
export type TaskKey = readonly [projectId: Id, taskId: Id]
export type State = 'running' | 'waiting' | 'attention' | 'ended' | 'unknown'
export interface ProjectView {
  schema: 'skylore-board/v1'
  projectId: Id
  name: string | null
  connection: 'ready' | 'stale' | 'offline'
  syncedAt: Instant | null
  coverage: 'complete' | 'partial' | 'unknown' // task directory only
  gaps: string[]
  members: Member[]
  tasks: Task[]
}
export interface Member {
  id: Id
  name: string | null
  role: string | null
  position: 'agent' | 'planner' | 'worker' | 'advisor' | 'review' | 'unknown'
}
export interface Task {
  team?: {
    members: Id[], agentId: Id, plannerId: Id, reviewerId: Id
    work: { stepId: Id, key: string | null, approved: boolean }[]
    checkpoints?: { stepId: Id, sourceStepId: Id, direct: boolean, stage: 'item' | 'joint',
      submitted: boolean, verdict: 'pass' | 'revise' | null }[]
    routes: { from: Id, to: Id, kind: string, stepId: Id, at: Instant, replyAt?: Instant }[]
    messages: { from: Id, to: Id[], kind: string, stepId: Id | null, at: Instant, text: string }[]
  }
  taskId: Id
  displayNo: string | null
  title: string | null
  phase: string | null
  planRev: number | null
  paused: boolean | null
  pendingDecision: boolean | null
  state: State
  updatedAt: Instant | null
  detail: 'summary' | 'loaded' | 'partial'
  result: string | null
  gaps: string[]
  steps: Step[]
  attempts: Attempt[]
  reviews: Review[]
  letters: Letter[]
  links: Link[]
  events: SpecialEvent[]
}
export interface Step {
  stepId: Id
  title: string | null
  kind: string | null
  ownerId: Id | null
  state: string // Core state, or 'unknown'
  reason: string | null
  next: string | null
  updatedAt: Instant | null
  planRev: number | null
  attemptId: Id | null
  source: 'caller' | 'handoff' | null
}
export interface Attempt {
  attemptId: Id
  stepId: Id
  memberId: Id | null
  status: string
  deliveryState: string | null
  retryOf: Id | null
  reason: string | null
  claimedAt: Instant | null
  dispatchAt: Instant | null
  finishedAt: Instant | null
}
export interface Review {
  submissionId: Id
  planRev: number | null
  verdict: 'pass' | 'revise' | null
  stepId: Id | null // null on the current L0 projection
}
export interface Letter {
  messageId: Id // l2.read.letters[].id
  stepId: Id | null // receiving step
  from: Id | 'user' | null
  to: Id | null
  kind: string
  createdAt: Instant | null
  readAt: Instant | null
  text: string | null // short, display-safe excerpt
}
export interface Link {
  id: Id
  messageId: Id // authoritative letter in this task
  fromStepId: Id | null // null means start at the sender, never guess a step
  toStepId: Id
  special: boolean
}
export interface SpecialEvent {
  eventId: Id
  source: 'notice' | 'transfer' | 'ruling' | 'decision' | 'staffing'
  operation: string
  at: Instant | null
  stepId: Id | null
  attemptId: Id | null
  text: string | null
}
export interface SampleSet {
  schema: 'skylore-board-samples/v1'
  generatedBy: 'API-02'
  projects: ProjectView[]
}
