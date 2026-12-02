import { describe, expect, it } from 'vitest'
import { createSeedLevels, PORTAL_LOOP_LEVEL_ID } from '../src/levels/levels'
import { startShot, stepSession, makeSave, restoreSession, type ShotSession } from '../src/physics/shot'
import { advanceBy, createEngine, createInitialState } from '../src/physics/engine'
import { EditHistory } from '../src/state/history'
import {
  addPortalPairFromSegment,
  updatePortalDoor,
  removePortalPair,
  movePortalDoorBy,
} from '../src/state/edits'
import type { Level, SimState } from '../src/physics/types'

function portalSignature(state: SimState) {
  return state.contacts
    .filter((c) => c.entityKind === 'portal' && c.portal)
    .map((c) => ({
      index: c.portal!.portalIndex,
      pair: c.portal!.pairId,
      entry: c.portal!.entryDoorId,
      exit: c.portal!.exitDoorId,
      s: Number(c.portal!.s.toFixed(9)),
      entryPoint: [Number(c.portal!.entryPoint.x.toFixed(9)), Number(c.portal!.entryPoint.y.toFixed(9))],
      exitPoint: [Number(c.portal!.exitPoint.x.toFixed(9)), Number(c.portal!.exitPoint.y.toFixed(9))],
      vOut: [Number(c.outgoing.x.toFixed(9)), Number(c.outgoing.y.toFixed(9))],
      time: Number(c.time.toFixed(9)),
    }))
}

function stepUntilTerminal(session: ShotSession, guard = 200000) {
  let g = 0
  while (session.engine.state.status === 'flying' && g < guard) {
    stepSession(session)
    g += 1
  }
}

const portalLevel = (): Level => createSeedLevels().find((l) => l.id === PORTAL_LOOP_LEVEL_ID)!

describe('portal shot lifecycle', () => {
  it('the seeded portal level passes launch validation and reaches the budget verdict via the session API', () => {
    const started = startShot({ level: portalLevel(), options: { maxPortalTransits: 4, broadPhase: 'scan' } })
    expect(started.ok).toBe(true)
    const session = started.session!
    stepUntilTerminal(session)
    expect(session.engine.state.status).toBe('portal-limit')
    expect(session.engine.state.portalTransits).toBe(4)
    expect(session.engine.state.limitReason).toContain('预算')
  })

  it('save mid-chain then restore reproduces door order, s, velocities and exit results', () => {
    const level = portalLevel()
    const started = startShot({ level, options: { maxPortalTransits: 8, broadPhase: 'scan' } })
    const session = started.session!
    // Advance until at least two portal traversals have been logged.
    let guard = 0
    while (session.engine.state.portalTransits < 2 && guard < 200000) {
      stepSession(session)
      guard += 1
    }
    expect(session.engine.state.portalTransits).toBeGreaterThanOrEqual(2)
    // A few more quanta after the chain point, then snapshot the save.
    for (let i = 0; i < 7; i += 1) stepSession(session)
    const save = makeSave(session, 'portal-mid-chain', 4242)
    const savedSignature = portalSignature(save.state)
    expect(savedSignature.length).toBeGreaterThanOrEqual(2)

    const restored = restoreSession(save, 'paused')
    // The restored log prefix must carry the identical portal events.
    expect(portalSignature(restored.engine.state)).toEqual(savedSignature)

    // Finish both from the same saved instant and compare full portal traces.
    stepUntilTerminal(session)
    stepUntilTerminal(restored)
    expect(session.engine.state.status).toBe(restored.engine.state.status)
    expect(portalSignature(session.engine.state)).toEqual(portalSignature(restored.engine.state))
    // Every recorded exit result is the paired door at the same offset s.
    for (const c of restored.engine.state.contacts) {
      if (c.entityKind !== 'portal' || !c.portal) continue
      const p = c.portal
      const pair = restored.engine.table.portals!.find((x) => x.id === p.pairId)!
      const exitDoor = pair.doors.find((d) => d.id === p.exitDoorId)!
      expect(p.exitPoint.x).toBeCloseTo(exitDoor.center.x + p.s * exitDoor.u.x, 9)
      expect(p.exitPoint.y).toBeCloseTo(exitDoor.center.y + p.s * exitDoor.u.y, 9)
      // Speed magnitude is preserved by every teleport.
      expect(Math.hypot(c.outgoing.x, c.outgoing.y)).toBeCloseTo(Math.hypot(c.incoming.x, c.incoming.y), 8)
    }
  })

  it('scan and spatial-index broad phases produce identical portal semantics', () => {
    const level = portalLevel()
    const run = (broadPhase: 'scan' | 'bvh') => {
      const state = createInitialState(
        { x: level.emitter.x, y: level.emitter.y },
        { x: 0, y: -level.emitter.speed },
      )
      const engine = createEngine(level.table, state, { maxPortalTransits: 5, broadPhase })
      let g = 0
      while (state.status === 'flying' && g < 200000) {
        advanceBy(engine, 1 / 240)
        g += 1
      }
      return { status: state.status, sig: portalSignature(state) }
    }
    const scan = run('scan')
    const bvh = run('bvh')
    expect(bvh.status).toBe(scan.status)
    expect(bvh.sig).toEqual(scan.sig)
    expect(scan.sig.length).toBe(5)
  })
})

describe('portal editor operations and undo history', () => {
  it('rejects a new pair whose door A drag overlaps a solid disc', () => {
    const level = portalLevel()
    level.table.obstacles.push({ id: 'blocker', kind: 'disc', name: '挡门盘', center: { x: 190, y: 300 }, radius: 40 })
    // Drag a horizontal segment straight through the disc / door A region.
    const res = addPortalPairFromSegment(level, { a: { x: 150, y: 300 }, b: { x: 230, y: 300 } })
    expect(res.errors.length).toBeGreaterThan(0)
    expect(res.errors.some((e) => e.includes('重叠'))).toBe(true)
    // The rejected edit returns the unchanged level (nothing committed).
    expect(res.level).toBe(level)
    expect(level.table.portals?.length ?? 0).toBe(1)
  })

  it('half-width edits propagate to both doors; move clamps inside the table; delete removes the pair', () => {
    let level = portalLevel()
    const pairId = level.table.portals![0].id
    const doorA = level.table.portals![0].doors[0]
    const doorB = level.table.portals![0].doors[1]
    level = updatePortalDoor(level, doorA.id, { a: 80 })
    let pair = level.table.portals!.find((p) => p.id === pairId)!
    expect(pair.doors[0].a).toBe(80)
    expect(pair.doors[1].a).toBe(80)
    // Move door A far outside: center is clamped so the segment stays on desk.
    level = movePortalDoorBy(level, doorA.id, 5000, 5000)
    pair = level.table.portals!.find((p) => p.id === pairId)!
    const moved = pair.doors[0]
    const epX = Math.abs(moved.a * moved.u.x)
    const epY = Math.abs(moved.a * moved.u.y)
    expect(moved.center.x - epX).toBeGreaterThanOrEqual(-1e-6)
    expect(moved.center.x + epX).toBeLessThanOrEqual(level.table.width + 1e-6)
    expect(moved.center.y - epY).toBeGreaterThanOrEqual(-1e-6)
    expect(moved.center.y + epY).toBeLessThanOrEqual(level.table.height + 1e-6)
    level = removePortalPair(level, pairId)
    expect(level.table.portals ?? []).toHaveLength(0)
    // Door B reference remains valid only via the old snapshot.
    expect(doorB.id).toBeTruthy()
  })

  it('EditHistory supports undo/redo and coalesces a drag burst into one step', () => {
    const h = new EditHistory<number[]>(80, 1000)
    // One drag gesture: the first snapshot is the pre-gesture document; the
    // rapid follow-up commits with the same coalesce key are dropped.
    h.push([0], 'drag', 0)
    h.push([0, 1], 'drag', 100)
    h.push([0, 1, 2], 'drag', 200)
    expect(h.canUndo).toBe(true)
    // Current document after the drag is [0,1,2,3]; one undo restores [0].
    expect(h.undo([0, 1, 2, 3])).toEqual([0])
    expect(h.canRedo).toBe(true)
    expect(h.redo([0])).toEqual([0, 1, 2, 3])
    // A discrete field edit snapshots the current document as its own step.
    h.push([0, 1, 2, 3], 'field', 2000)
    expect(h.undo([9])).toEqual([0, 1, 2, 3])
  })
})
