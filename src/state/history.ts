/**
 * Tiny snapshot history for editor documents. The React layer keeps one
 * instance in a ref and bumps a revision counter to re-render button states.
 *
 * Coalescing merges a burst of pointer-drag snapshots into a single undo
 * step: the first snapshot for a coalesce key is kept and later snapshots
 * within `coalesceMs` are dropped, so one drag = one undo.
 */
export class EditHistory<T> {
  private past: T[] = []
  private future: T[] = []
  private lastKey: string | null = null
  private lastAt = 0

  constructor(private readonly limit = 80, private readonly coalesceMs = 900) {}

  /** Push the document state *before* the next mutation. */
  push(snapshot: T, coalesceKey?: string, now: number = Date.now()): void {
    if (
      coalesceKey !== undefined &&
      this.lastKey === coalesceKey &&
      now - this.lastAt <= this.coalesceMs
    ) {
      return
    }
    this.past.push(snapshot)
    if (this.past.length > this.limit) this.past.shift()
    this.future = []
    this.lastKey = coalesceKey ?? null
    this.lastAt = now
  }

  /**
   * Undo: the caller passes the current document; it is pushed to the redo
   * stack and the previous snapshot is returned. Null when nothing to undo.
   */
  undo(current: T): T | null {
    const prev = this.past.pop()
    if (prev === undefined) return null
    this.future.push(current)
    this.lastKey = null
    return prev
  }

  /** Redo: pop the next snapshot, pushing the current document to past. */
  redo(current: T): T | null {
    const next = this.future.pop()
    if (next === undefined) return null
    this.past.push(current)
    this.lastKey = null
    return next
  }

  get canUndo(): boolean {
    return this.past.length > 0
  }

  get canRedo(): boolean {
    return this.future.length > 0
  }

  get undoDepth(): number {
    return this.past.length
  }

  get redoDepth(): number {
    return this.future.length
  }

  clear(): void {
    this.past = []
    this.future = []
    this.lastKey = null
    this.lastAt = 0
  }
}
