import type { ProjectView } from '../../contract/board.d.ts'

export interface BoardView {
  /** True only for accepted snapshots. Late updates after disposal are ignored. */
  update(view: ProjectView, options?: { live?: boolean }): boolean
  /** Clear a previous project before resolving the next one. */
  loading(): void
  /** No usable project or initial read. Use an offline snapshot for a known project. */
  fail(): void
  destroy(): void
  dispose(): void
}
export interface BoardOptions {
  /** Start in the task map and confine details to the embedding pane. */
  docked?: boolean
  initialView?: ProjectView
  /** Complete set of requested task IDs within the selected project, at most two. */
  onSelection?: (taskIds: string[]) => void | Promise<unknown>
}
export function mountBoard(element: HTMLElement, options?: BoardOptions): BoardView
/** Build-time JavaScript expression with no imports or external runtime resources. */
export function boardSource(): string
