import { useCallback, useEffect, useRef, useState } from 'react'
import type { EmitterSettings, Level, SaveRecord, ShotSummary, SimState } from '../physics/types'
import type { Vec2 } from '../physics/geometry'
import { cloneSimState } from '../physics/types'
import type { ShotSession, StartShotResult } from '../physics/shot'
import { makeSave, restoreSession, restartShot, startShot, stepSession, summaryOf } from '../physics/shot'
import { compareBroadPhases, type ComparisonReport } from '../physics/diagnostics'
import { buildTraceLegs } from '../physics/trace'
import { advanceBy } from '../physics/engine'
import { createEmptyLevel, createSeedLevels, uniqueLevelTemplate } from '../levels/levels'
import type { Selection } from '../render/draw'
import { EditHistory } from './history'
import {
  addDisc,
  addPortalPairFromSegment,
  addSegment,
  bumpVersion,
  clampEmitter,
  cloneLevel,
  removePortalPair as removePortalPairEdit,
  findPortalDoor,
  moveObstacleBy,
  movePortalDoorBy,
  removeObstacle,
  renameLevel,
  renamePortalPair as renamePortalPairEdit,
  resizePortalDoorEndpoint,
  flipPortalDoorDirection,
  setEmitter,
  setExit,
  uniqueLevelName,
  updateObstacle,
  updatePortalDoor,
} from './edits'
import {
  deleteSave,
  getSave,
  isProjectDocument,
  loadProject,
  loadSaves,
  makeProject,
  putSave,
  storeProject,
} from '../storage/db'

export type EditMode =
  | 'select'
  | 'move'
  | 'add-segment'
  | 'add-disc'
  | 'add-portal'
  | 'place-emitter'
  | 'place-exit'
export type SpeedPreset = 0.5 | 1 | 2 | 4
export type Phase =
  | 'ready'
  | 'playing'
  | 'paused'
  | 'won'
  | 'undetermined'
  | 'contact-limit'
  | 'portal-limit'
  | 'portal-cycle'

interface Toast {
  id: number
  text: string
  kind: 'ok' | 'error' | 'info'
}

interface LabState {
  levels: Level[]
  activeId: string
  selection: Selection
  editMode: EditMode
  showGrid: boolean
  tickSeconds: number
  broadPhase: 'scan' | 'bvh'
  speed: SpeedPreset
  /** Maximum portal traversals per shot (budget stop). */
  portalBudget: number
  saves: SaveRecord[]
  comparison: ComparisonReport | null
  toast: Toast | null
  restoredNotice: string | null
  shotSummary: ShotSummary | null
  phase: Phase
}

const STORAGE_DEBOUNCE = 350
const DEFAULT_PORTAL_BUDGET = 12

/**
 * Central editor/player state.
 *
 * The live engine session is deliberately kept outside React state: the
 * simulation is mutable and advances many times per second, while React only
 * receives cloned snapshots at well-defined points (after a step or a batch
 * of fixed quanta). Rendering can therefore never influence physics.
 */
export function useLab() {
  const [state, setState] = useState<LabState>(() => ({
    levels: createSeedLevels(),
    activeId: '',
    selection: { type: 'none' },
    editMode: 'select',
    showGrid: true,
    tickSeconds: 1 / 240,
    broadPhase: 'bvh',
    speed: 1,
    portalBudget: DEFAULT_PORTAL_BUDGET,
    saves: [],
    comparison: null,
    toast: null,
    restoredNotice: null,
    shotSummary: null,
    phase: 'ready',
  }))

  const sessionRef = useRef<ShotSession | null>(null)
  const [snapshot, setSnapshot] = useState<SimState | null>(null)
  const [running, setRunning] = useState(false)
  const [sessionError, setSessionError] = useState<string[] | null>(null)
  const [revision, setRevision] = useState(0)
  const [booted, setBooted] = useState(false)
  const speedRef = useRef<SpeedPreset>(1)
  speedRef.current = state.speed

  // Mirrors of the latest editor document for event-handler history commits
  // (callbacks may run between renders; refs never observe stale state).
  const levelsRef = useRef<Level[]>(state.levels)
  levelsRef.current = state.levels
  const activeIdRef = useRef<string>(state.activeId)
  activeIdRef.current = state.activeId
  const historyRef = useRef(new EditHistory<Level[]>())
  const [histTick, setHistTick] = useState(0)

  // Boot from IndexedDB; fall back to seeds (or a warning toast) if unavailable.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [project, saves] = await Promise.all([loadProject(), loadSaves()])
        if (cancelled) return
        if (project && isProjectDocument(project)) {
          const activeId = project.levels.some((l) => l.id === project.levelId)
            ? project.levelId
            : project.levels[0].id
          setState((prev) => ({
            ...prev,
            levels: project.levels,
            activeId,
            saves,
            restoredNotice: `已从 IndexedDB 恢复工程：${project.levels.length} 个关卡 · ${new Date(project.updatedAt).toLocaleString()}`,
          }))
        } else {
          const seeds = createSeedLevels()
          setState((prev) => ({ ...prev, levels: seeds, activeId: seeds[0].id, saves }))
        }
      } catch (err) {
        const seeds = createSeedLevels()
        setState((prev) => ({
          ...prev,
          levels: seeds,
          activeId: seeds[0].id,
          toast: { id: Date.now(), text: `IndexedDB 不可用，使用临时关卡：${String(err)}`, kind: 'error' },
        }))
      } finally {
        if (!cancelled) setBooted(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const persistTimer = useRef<number | null>(null)
  const persist = useCallback((levels: Level[], activeId: string) => {
    if (persistTimer.current !== null) window.clearTimeout(persistTimer.current)
    persistTimer.current = window.setTimeout(() => {
      void storeProject(makeProject(activeId, levels, Date.now())).catch((err) => {
        setState((prev) => ({
          ...prev,
          toast: { id: Date.now(), text: `保存工程失败：${String(err)}`, kind: 'error' },
        }))
      })
    }, STORAGE_DEBOUNCE)
  }, [])

  const showToast = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    setState((prev) => ({ ...prev, toast: { id: Date.now(), text, kind } }))
  }, [])

  const dismissToast = useCallback(() => setState((prev) => ({ ...prev, toast: null })), [])

  /**
   * Records the current document as an undo snapshot BEFORE the next edit.
   * A coalesce key merges the many pointer-move commits of one drag into a
   * single undo step (the first pre-gesture snapshot is retained).
   */
  const pushHistory = useCallback((coalesceKey?: string) => {
    historyRef.current.push(levelsRef.current, coalesceKey)
    setHistTick((t) => t + 1)
  }, [])

  const reconcileSelection = (levels: Level[], selection: Selection): Selection => {
    if (selection.type === 'portal' && selection.id) {
      const found = levels.some((l) => findPortalDoor(l, selection.id))
      if (!found) return { type: 'none' }
    }
    if ((selection.type === 'segment' || selection.type === 'disc') && selection.id) {
      const found = levels.some((l) => l.table.obstacles.some((o) => o.id === selection.id))
      if (!found) return { type: 'none' }
    }
    return selection
  }

  const undo = useCallback(() => {
    const prev = historyRef.current.undo(levelsRef.current)
    if (!prev) return
    persist(prev, activeIdRef.current)
    setState((prevState) => ({
      ...prevState,
      levels: prev,
      selection: reconcileSelection(prev, prevState.selection),
    }))
    setHistTick((t) => t + 1)
  }, [persist])

  const redo = useCallback(() => {
    const next = historyRef.current.redo(levelsRef.current)
    if (!next) return
    persist(next, activeIdRef.current)
    setState((prevState) => ({
      ...prevState,
      levels: next,
      selection: reconcileSelection(next, prevState.selection),
    }))
    setHistTick((t) => t + 1)
  }, [persist])

  const syncSnapshot = useCallback(() => {
    const session = sessionRef.current
    if (!session) {
      setSnapshot(null)
      return
    }
    setSnapshot(cloneSimState(session.engine.state))
    setState((prev) => ({ ...prev, phase: session.phase }))
    setRevision((r) => r + 1)
  }, [])

  // ----- level edits -------------------------------------------------------

  // Edit helpers update through a single functional updater so rapid pointer
  // drags never observe stale React state. The level's version is bumped on
  // every commit; the caller supplies the helper (which may bump itself), and
  // we keep whichever version is larger to stay monotonic.
  const mutateActive = useCallback(
    (mutate: (level: Level) => Level, opts: { bump: boolean; selection?: Selection; historyKey?: string }) => {
      pushHistory(opts.historyKey)
      setState((prev) => {
        let changed = false
        const levels = prev.levels.map((level) => {
          if (level.id !== prev.activeId) return level
          const next = mutate(level)
          changed = true
          if (opts.bump && next.version === level.version) return bumpVersion(next)
          return next
        })
        if (!changed) return prev
        persist(levels, prev.activeId)
        return { ...prev, levels, selection: opts.selection ?? prev.selection }
      })
    },
    [persist, pushHistory],
  )

  const selectLevel = useCallback(
    (id: string) => {
      remainderRef.current = 0
      sessionRef.current = null
      setSnapshot(null)
      setRunning(false)
      setSessionError(null)
      setState((prev) => {
        persist(prev.levels, id)
        return { ...prev, activeId: id, selection: { type: 'none' }, editMode: 'select', phase: 'ready', shotSummary: null }
      })
    },
    [persist],
  )

  const addLevel = useCallback(
    (kind: 'empty' | 'template') => {
      pushHistory()
      setState((prev) => {
        const template = kind === 'template' ? uniqueLevelTemplate(prev.levels) : createEmptyLevel()
        const id = `level-${Math.random().toString(36).slice(2, 9)}`
        const level: Level = { ...template, id, name: uniqueLevelName(prev.levels, template.name), version: 1 }
        const levels = [...prev.levels, level]
        persist(levels, id)
        sessionRef.current = null
        setSnapshot(null)
        setRunning(false)
        return { ...prev, levels, activeId: id, selection: { type: 'none' }, editMode: 'select', phase: 'ready', shotSummary: null }
      })
    },
    [persist, pushHistory],
  )

  const duplicateLevel = useCallback(() => {
    pushHistory()
    setState((prev) => {
      const source = prev.levels.find((l) => l.id === prev.activeId)
      if (!source) return prev
      const id = `level-${Math.random().toString(36).slice(2, 9)}`
      const level: Level = { ...cloneLevel(source), id, name: uniqueLevelName(prev.levels, `${source.name} 副本`), version: 1 }
      const levels = [...prev.levels, level]
      persist(levels, id)
      sessionRef.current = null
      setSnapshot(null)
      setRunning(false)
      return { ...prev, levels, activeId: id, selection: { type: 'none' }, phase: 'ready', shotSummary: null }
    })
  }, [persist, pushHistory])

  const deleteLevel = useCallback(
    (id: string) => {
      pushHistory()
      setState((prev) => {
        if (prev.levels.length <= 1) {
          return { ...prev, toast: { id: Date.now(), text: '至少保留一个关卡', kind: 'error' } }
        }
        const levels = prev.levels.filter((l) => l.id !== id)
        const activeId = prev.activeId === id ? levels[0].id : prev.activeId
        persist(levels, activeId)
        if (prev.activeId === id) {
          sessionRef.current = null
          setSnapshot(null)
          setRunning(false)
        }
        return { ...prev, levels, activeId, selection: { type: 'none' }, phase: 'ready', shotSummary: null }
      })
    },
    [persist, pushHistory],
  )

  const setSelection = useCallback((selection: Selection) => setState((prev) => ({ ...prev, selection })), [])
  const setDescription = useCallback(
    (description: string) => {
      mutateActive((level) => ({ ...level, description }), { bump: false, historyKey: 'description' })
    },
    [mutateActive],
  )
  const setEditMode = useCallback((editMode: EditMode) => setState((prev) => ({ ...prev, editMode })), [])
  // Geometry/emitter edits bump the level version; the version is a revision
  // counter that lets a frozen shot detect drift and lets saves record exactly
  // which layout they belong to. Name/description edits do not bump.
  const setEmitterDraft = useCallback(
    (patch: Partial<EmitterSettings>) => {
      mutateActive(
        (level) => setEmitter(level, clampEmitter({ ...level.emitter, ...patch }, level.table)),
        { bump: true, selection: { type: 'emitter' }, historyKey: 'emitter' },
      )
    },
    [mutateActive],
  )
  const updateObstacleDraft = useCallback(
    (id: string, patch: Record<string, unknown>) => {
      mutateActive((level) => updateObstacle(level, id, patch), { bump: true, historyKey: `obstacle-edit:${id}` })
    },
    [mutateActive],
  )
  const translateObstacle = useCallback(
    (id: string, dx: number, dy: number) => {
      mutateActive((level) => moveObstacleBy(level, id, dx, dy), { bump: true, historyKey: `obstacle-move:${id}` })
    },
    [mutateActive],
  )
  const moveExit = useCallback(
    (center: Vec2, radius?: number) => {
      mutateActive((level) => setExit(level, center, radius ?? level.table.exit.radius), {
        bump: true,
        selection: { type: 'exit' },
        historyKey: 'exit-move',
      })
    },
    [mutateActive],
  )
  const renameActive = useCallback(
    (name: string) => mutateActive((level) => renameLevel(level, name), { bump: false, historyKey: 'level-rename' }),
    [mutateActive],
  )

  const createSegment = useCallback(
    (a: Vec2, b: Vec2) => {
      pushHistory()
      setState((prev) => {
        const levels = prev.levels.map((level) => {
          if (level.id !== prev.activeId) return level
          const res = addSegment(level, a, b)
          const withId = { ...bumpVersion(res.level), _lastAdded: res.id } as Level
          return withId
        })
        const active = levels.find((l) => l.id === prev.activeId)!
        const added = (active as unknown as { _lastAdded?: string })._lastAdded
        delete (active as unknown as { _lastAdded?: string })._lastAdded
        persist(levels, prev.activeId)
        return { ...prev, levels, selection: added ? { type: 'segment', id: added } : prev.selection }
      })
    },
    [persist, pushHistory],
  )

  const createDisc = useCallback(
    (center: Vec2, radius: number) => {
      pushHistory()
      setState((prev) => {
        const levels = prev.levels.map((level) => {
          if (level.id !== prev.activeId) return level
          const res = addDisc(level, center, radius)
          return { ...bumpVersion(res.level), _lastAdded: res.id } as Level
        })
        const active = levels.find((l) => l.id === prev.activeId)!
        const added = (active as unknown as { _lastAdded?: string })._lastAdded
        delete (active as unknown as { _lastAdded?: string })._lastAdded
        persist(levels, prev.activeId)
        return { ...prev, levels, selection: added ? { type: 'disc', id: added } : prev.selection }
      })
    },
    [persist, pushHistory],
  )

  // ----- portal pair edits -------------------------------------------------

  /** Creates a paired door set from a dragged segment (door A). */
  const createPortalPair = useCallback(
    (a: Vec2, b: Vec2) => {
      const prevLevels = levelsRef.current
      const activeId = activeIdRef.current
      const active = prevLevels.find((l) => l.id === activeId) ?? prevLevels[0]
      const res = addPortalPairFromSegment(active, { a, b })
      if (res.errors.length > 0) {
        showToast(`传送门对未创建：${res.errors[0]}`, 'error')
        return
      }
      pushHistory()
      const levels = prevLevels.map((l) => (l.id === active.id ? res.level : l))
      persist(levels, active.id)
      setState((prev) => ({
        ...prev,
        levels,
        selection: { type: 'portal', id: res.doorAId },
        toast: { id: Date.now(), text: '已创建成对传送门：拖动门体移动，拖端点改方向与半宽，右侧可编辑两扇门', kind: 'ok' },
      }))
    },
    [persist, pushHistory, showToast],
  )

  const updatePortalDoorDraft = useCallback(
    (doorId: string, patch: Parameters<typeof updatePortalDoor>[2]) => {
      mutateActive((level) => updatePortalDoor(level, doorId, patch), {
        bump: true,
        historyKey: `portal-door:${doorId}`,
      })
    },
    [mutateActive],
  )

  const movePortalDoor = useCallback(
    (doorId: string, dx: number, dy: number) => {
      mutateActive((level) => movePortalDoorBy(level, doorId, dx, dy), {
        bump: true,
        historyKey: `portal-move:${doorId}`,
      })
    },
    [mutateActive],
  )

  const resizePortalDoor = useCallback(
    (doorId: string, p: Vec2, which: 'plus' | 'minus') => {
      mutateActive((level) => resizePortalDoorEndpoint(level, doorId, p, which), {
        bump: true,
        historyKey: `portal-resize:${doorId}`,
      })
    },
    [mutateActive],
  )

  const flipPortalDoor = useCallback(
    (doorId: string) => {
      mutateActive((level) => flipPortalDoorDirection(level, doorId), { bump: true })
      showToast('已翻转门的有向法向：触发侧与 s 方向同时反向', 'info')
    },
    [mutateActive, showToast],
  )

  const renamePortalPair = useCallback(
    (pairId: string, name: string) => {
      mutateActive((level) => renamePortalPairEdit(level, pairId, name), {
        bump: false,
        historyKey: `portal-rename:${pairId}`,
      })
    },
    [mutateActive],
  )

  const deletePortalPair = useCallback(
    (pairId: string) => {
      mutateActive((level) => removePortalPairEdit(level, pairId), { bump: true, selection: { type: 'none' } })
      showToast('已删除传送门对', 'ok')
    },
    [mutateActive, showToast],
  )

  const deleteSelected = useCallback(() => {
    const selection = state.selection
    if (!selection.id) return
    if (selection.type === 'portal') {
      const found = findPortalDoor(state.levels.find((l) => l.id === state.activeId)!, selection.id)
      if (found) {
        deletePortalPair(found.pair.id)
        return
      }
    }
    pushHistory()
    setState((prev) => {
      if (!prev.selection.id) return prev
      const id = prev.selection.id
      const levels = prev.levels.map((level) =>
        level.id === prev.activeId ? bumpVersion(removeObstacle(level, id)) : level,
      )
      persist(levels, prev.activeId)
      return { ...prev, levels, selection: { type: 'none' } }
    })
  }, [state.selection, state.levels, state.activeId, deletePortalPair, persist, pushHistory])

  const setPortalBudget = useCallback((value: number) => {
    const clamped = Math.min(200, Math.max(1, Math.round(Number.isFinite(value) ? value : DEFAULT_PORTAL_BUDGET)))
    setState((prev) => ({ ...prev, portalBudget: clamped }))
  }, [])

  // ----- shot lifecycle ----------------------------------------------------

  const applyStart = useCallback((res: StartShotResult) => {
    if (!res.ok || !res.session) {
      setSessionError(res.errors)
      setRunning(false)
      return
    }
    sessionRef.current = res.session
    remainderRef.current = 0
    setSessionError(null)
    setSnapshot(cloneSimState(res.session.engine.state))
    setState((prev) => ({
      ...prev,
      phase: res.startedInExit ? 'won' : 'playing',
      shotSummary: res.startedInExit ? summaryOf(res.session!) : null,
      toast: res.startedInExit
        ? { id: Date.now(), text: '发射点已在出口内部：立即判定成功', kind: 'ok' }
        : prev.toast,
    }))
    setRunning(!res.startedInExit)
    setRevision((r) => r + 1)
  }, [])

  const launch = useCallback(() => {
    const level = state.levels.find((l) => l.id === state.activeId)
    if (!level) return
    applyStart(
      startShot({
        level,
        options: {
          broadPhase: state.broadPhase,
          tickSeconds: state.tickSeconds,
          maxPortalTransits: state.portalBudget,
        },
      }),
    )
  }, [applyStart, state.activeId, state.broadPhase, state.levels, state.tickSeconds, state.portalBudget])

  const pause = useCallback(() => {
    remainderRef.current = 0
    setRunning(false)
    const session = sessionRef.current
    if (session && session.phase === 'playing') {
      session.phase = 'paused'
      setState((prev) => ({ ...prev, phase: 'paused' }))
    }
    syncSnapshot()
  }, [syncSnapshot])

  const play = useCallback(() => {
    const session = sessionRef.current
    if (!session) return
    if (
      session.phase === 'won' ||
      session.phase === 'undetermined' ||
      session.phase === 'contact-limit' ||
      session.phase === 'portal-limit' ||
      session.phase === 'portal-cycle'
    ) {
      return
    }
    session.phase = 'playing'
    setState((prev) => ({ ...prev, phase: 'playing' }))
    setRunning(true)
  }, [])

  const terminalToast = useCallback((status: SimState['status'], state2: SimState) => {
    if (status === 'undetermined') {
      showToast(`接触未定，已暂停：${state2.undetermined?.reason ?? ''}`, 'error')
    } else if (status === 'portal-limit') {
      showToast(state2.limitReason ?? '穿门预算已达上限，预算停止', 'error')
    } else if (status === 'portal-cycle') {
      showToast(state2.portalCycle?.reason ?? state2.limitReason ?? '检测到重复门状态，已暂停', 'error')
    } else if (status === 'contact-limit') {
      showToast(state2.limitReason ?? '接触次数超过安全阀', 'error')
    }
  }, [showToast])

  const stepOnce = useCallback(() => {
    const session = sessionRef.current
    if (!session) return
    if (
      session.phase === 'won' ||
      session.phase === 'undetermined' ||
      session.phase === 'contact-limit' ||
      session.phase === 'portal-limit' ||
      session.phase === 'portal-cycle'
    ) {
      showToast('该局已结束，请重新开始或恢复存档', 'error')
      return
    }
    setRunning(false)
    if (session.phase === 'ready' || session.phase === 'paused') session.phase = 'playing'
    const result = stepSession(session)
    if (result.undetermined) {
      showToast(`接触未定，已暂停：${result.undetermined.reason}`, 'error')
    }
    syncSnapshot()
    const status = session.engine.state.status
    if (
      status === 'won' ||
      status === 'undetermined' ||
      status === 'contact-limit' ||
      status === 'portal-limit' ||
      status === 'portal-cycle'
    ) {
      setState((prev) => ({ ...prev, shotSummary: summaryOf(session), phase: session.phase }))
      if (status !== 'won') terminalToast(status, session.engine.state)
    }
  }, [showToast, syncSnapshot, terminalToast])

  const restart = useCallback(() => {
    const session = sessionRef.current
    if (!session) return
    applyStart(
      restartShot(session, {
        broadPhase: state.broadPhase,
        tickSeconds: state.tickSeconds,
        maxPortalTransits: state.portalBudget,
      }),
    )
  }, [applyStart, state.broadPhase, state.tickSeconds, state.portalBudget])

  const clearSession = useCallback(() => {
    remainderRef.current = 0
    sessionRef.current = null
    setSnapshot(null)
    setRunning(false)
    setState((prev) => ({ ...prev, phase: 'ready', shotSummary: null }))
    setRevision((r) => r + 1)
  }, [])

  // Advance only whole fixed quanta; wall clock merely selects how many.
  // A persistent remainder carries sub-quantum time across frames so continuous
  // playback tracks wall time accurately without ever advancing a partial step.
  const remainderRef = useRef(0)
  const advanceFrames = useCallback(
    (deltaMs: number) => {
      const session = sessionRef.current
      if (!session || !running) return
      if (session.phase !== 'playing' && session.phase !== 'ready') {
        setRunning(false)
        return
      }
      session.phase = 'playing'
      setState((prev) => (prev.phase === 'playing' ? prev : { ...prev, phase: 'playing' }))
      const quantum = session.engine.options.tickSeconds
      // Wall time scaled by the speed preset, clamped so a background tab does
      // not fast-forward the shot.
      remainderRef.current += Math.min((deltaMs / 1000) * speedRef.current, 0.5)
      let guard = 0
      while (remainderRef.current + 1e-12 >= quantum && guard < 600) {
        advanceBy(session.engine, quantum)
        remainderRef.current -= quantum
        guard += 1
        if (session.engine.state.status !== 'flying') break
      }
      const engineState = session.engine.state
      if (engineState.status !== 'flying') {
        session.phase =
          engineState.status === 'won'
            ? 'won'
            : engineState.status === 'undetermined'
              ? 'undetermined'
              : engineState.status === 'portal-limit'
                ? 'portal-limit'
                : engineState.status === 'portal-cycle'
                  ? 'portal-cycle'
                  : 'contact-limit'
        setRunning(false)
        setState((prev) => ({
          ...prev,
          phase: session.phase,
          shotSummary: summaryOf(session),
          toast:
            engineState.status === 'undetermined'
              ? { id: Date.now(), text: `接触未定，已暂停：${engineState.undetermined?.reason ?? ''}`, kind: 'error' }
              : engineState.status === 'portal-limit'
                ? { id: Date.now(), text: engineState.limitReason ?? '穿门预算停止', kind: 'error' }
                : engineState.status === 'portal-cycle'
                  ? { id: Date.now(), text: engineState.portalCycle?.reason ?? '检测到重复门状态，已暂停', kind: 'error' }
                  : prev.toast,
        }))
      }
      setSnapshot(cloneSimState(engineState))
      setRevision((r) => r + 1)
    },
    [running],
  )

  // ----- saves -------------------------------------------------------------

  const refreshSaves = useCallback(async () => {
    const saves = await loadSaves()
    setState((prev) => ({ ...prev, saves }))
  }, [])

  const saveShot = useCallback(
    async (label: string) => {
      const session = sessionRef.current
      if (!session) {
        showToast('没有正在进行的试玩，无法存档', 'error')
        return
      }
      const save = makeSave(session, label || `存档 ${new Date().toLocaleTimeString()}`, Date.now())
      try {
        await putSave(save)
        await refreshSaves()
        showToast('已存档：物理时间 / 位置速度 / 穿门与接触日志 / 冻结桌面 / 关卡版本', 'ok')
      } catch (err) {
        showToast(`存档失败：${String(err)}`, 'error')
      }
    },
    [refreshSaves, showToast],
  )

  const restoreSave = useCallback(
    async (id: string) => {
      try {
        const save = await getSave(id)
        if (!save) {
          showToast('存档不存在', 'error')
          return
        }
        const level = state.levels.find((l) => l.id === save.levelId)
        const restored = restoreSession(save, 'paused')
        remainderRef.current = 0
        sessionRef.current = restored
        setSnapshot(cloneSimState(restored.engine.state))
        setRunning(false)
        setSessionError(null)
        setRevision((r) => r + 1)
        setState((prev) => ({
          ...prev,
          phase: 'paused',
          shotSummary: null,
          toast: {
            id: Date.now(),
            text:
              level && level.version === save.levelVersion
                ? `已恢复存档（关卡版本 ${save.levelVersion}，含 ${save.state.portalTransits ?? 0} 次穿门）`
                : level
                  ? `已恢复存档（存档版本 ${save.levelVersion}，当前关卡已编辑为版本 ${level.version}，使用冻结桌面）`
                  : '已恢复存档的冻结桌面（原关卡已删除）',
            kind: 'ok',
          },
        }))
      } catch (err) {
        showToast(`恢复失败：${String(err)}`, 'error')
      }
    },
    [showToast, state.levels],
  )

  const removeSave = useCallback(
    async (id: string) => {
      try {
        await deleteSave(id)
        await refreshSaves()
        showToast('存档已删除', 'ok')
      } catch (err) {
        showToast(`删除失败：${String(err)}`, 'error')
      }
    },
    [refreshSaves, showToast],
  )

  const runComparison = useCallback((level: Level) => {
    setState((prev) => ({ ...prev, comparison: compareBroadPhases(level, { broadPhase: 'bvh' }) }))
  }, [])

  const setBroadPhase = useCallback((broadPhase: 'scan' | 'bvh') => {
    setState((prev) => ({ ...prev, broadPhase }))
  }, [])
  const setSpeed = useCallback((speed: SpeedPreset) => setState((prev) => ({ ...prev, speed })), [])
  const setTickSeconds = useCallback((tickSeconds: number) => {
    setState((prev) => ({ ...prev, tickSeconds }))
  }, [])
  const toggleGrid = useCallback(() => setState((prev) => ({ ...prev, showGrid: !prev.showGrid })), [])

  const resetWorkspace = useCallback(async () => {
    pushHistory()
    const seeds = createSeedLevels()
    sessionRef.current = null
    setSnapshot(null)
    setRunning(false)
    setState((prev) => ({
      ...prev,
      levels: seeds,
      activeId: seeds[0].id,
      selection: { type: 'none' },
      phase: 'ready',
      shotSummary: null,
      restoredNotice: null,
    }))
    await storeProject(makeProject(seeds[0].id, seeds, Date.now()))
    showToast('已恢复出厂关卡（含传送门循环）', 'ok')
  }, [pushHistory, showToast])

  const activeLevel = state.levels.find((l) => l.id === state.activeId) ?? state.levels[0]
  const session = sessionRef.current

  const frozenMismatch = (() => {
    if (!session) return null
    const live = state.levels.find((l) => l.id === session.levelId)
    if (!live) return '当前关卡已被删除，试玩仍使用开始时冻结的桌面。'
    if (live.version !== session.levelVersion) {
      return '关卡已编辑：当前试玩仍使用开始时冻结的桌面。点“发射”用新桌面开始新一局，“重开”按冻结桌面重放。'
    }
    return null
  })()

  const startPoint: Vec2 | null = session ? { x: session.emitter.x, y: session.emitter.y } : null

  return {
    levels: state.levels,
    activeLevel,
    activeId: state.activeId,
    selection: state.selection,
    editMode: state.editMode,
    showGrid: state.showGrid,
    tickSeconds: state.tickSeconds,
    broadPhase: state.broadPhase,
    speed: state.speed,
    portalBudget: state.portalBudget,
    saves: state.saves,
    comparison: state.comparison,
    toast: state.toast,
    restoredNotice: state.restoredNotice,
    shotSummary: state.shotSummary,
    sessionError,
    running,
    booted,
    revision,
    histTick,
    canUndo: historyRef.current.canUndo,
    canRedo: historyRef.current.canRedo,
    snapshot,
    phase: state.phase,
    hasSession: session !== null,
    stepCount: session?.stepCount ?? 0,
    engineStats: snapshot ? { ...snapshot.stats } : null,
    startPoint,
    undetermined: snapshot?.undetermined ?? null,
    portalCycle: snapshot?.portalCycle ?? null,
    portalTransits: snapshot?.portalTransits ?? 0,
    frozenMismatch,
    sessionLevelId: session?.levelId ?? null,
    sessionLevelVersion: session?.levelVersion ?? null,
    traceLegs: snapshot && session ? buildTraceLegs(snapshot, { x: session.emitter.x, y: session.emitter.y }) : [],
    selectLevel,
    addLevel,
    duplicateLevel,
    deleteLevel,
    renameActive,
    setDescription,
    setSelection,
    setEditMode,
    setEmitterDraft,
    updateObstacleDraft,
    translateObstacle,
    moveExit,
    createSegment,
    createDisc,
    createPortalPair,
    updatePortalDoorDraft,
    movePortalDoor,
    resizePortalDoor,
    flipPortalDoor,
    renamePortalPair,
    deletePortalPair,
    deleteSelected,
    undo,
    redo,
    setPortalBudget,
    launch,
    play,
    pause,
    stepOnce,
    restart,
    clearSession,
    advanceFrames,
    saveShot,
    restoreSave,
    removeSave,
    refreshSaves,
    runComparison,
    setBroadPhase,
    setSpeed,
    setTickSeconds,
    toggleGrid,
    resetWorkspace,
    showToast,
    dismissToast,
  }
}
