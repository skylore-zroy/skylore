import type { ProjectView } from '../../contract/board.d.ts'

type Awaitable<T> = T | Promise<T>
type Cursor = { instanceId: string, seq: number }
type ReadOptions = { signal?: AbortSignal, viewId?: string }
type Snapshot = Promise<ProjectView | null>

/** Host-only wire records. Consumers receive a validated ProjectView from Board. */
export interface ReadGateway {
  statusRead(options?: ReadOptions): Awaitable<unknown>
  subscribe(cursor: Cursor, options?: ReadOptions): Awaitable<unknown>
  progressRead(projectId: string, taskId: string | undefined, options: ReadOptions): Awaitable<unknown>
  taskRead(projectId: string, taskId: string, options?: ReadOptions): Awaitable<unknown>
  l2Read(projectId: string, taskId: string, offset: number, options?: ReadOptions): Awaitable<unknown>
  l2Mine?(projectId: string, options?: ReadOptions): Awaitable<unknown>
}
export interface CliGateway extends ReadGateway {
  resolveProject(directory: string, options?: ReadOptions): Promise<string | null>
}
export interface Board {
  sync(projectId: string): Snapshot
  view(projectId?: string): ProjectView | null
  expandTask(projectId: string, taskId: string): Snapshot
  collapseTask(projectId: string, taskId: string): Snapshot
  pollOnce(projectId: string): Snapshot
  watch(projectId: string, listener: (view: ProjectView) => unknown): () => void
  close(): void
}
export function createBoard(gateway: ReadGateway, options?: {
  staleMs?: number, now?: () => number, maxPages?: number
}): Board
export function createCliGateway(options?: {
  cliPath?: string, nodePath?: string, home?: string, fixture?: boolean,
  env?: Record<string, string | undefined>
}): CliGateway
