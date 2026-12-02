import { describe, expect, it } from 'vitest'
import type { Table } from '../src/physics/types'
import { advanceBy, createEngine, createInitialState } from '../src/physics/engine'
import {
  createPortalPair,
  portalVelocityTransform,
  solvePortalCrossing,
  validateTablePortals,
  composeChainFromEvents,
  ChainPrecomputeGuard,
} from '../src/physics/portals'
import { createSeedLevels, PORTAL_LOOP_LEVEL_ID } from '../src/levels/levels'

/** The exact canonical pair from the task statement. */
function canonicalTable(): Table {
  return {
    width: 960,
    height: 600,
    exit: { center: { x: 900, y: 560 }, radius: 20 },
    obstacles: [],
    portals: [
      {
        id: 'p1',
        name: '规范门对',
        doors: [
          { id: 'in', pairId: 'p1', slot: 0, name: '入口', center: { x: 400, y: 300 }, u: { x: 1, y: 0 }, n: { x: 0, y: 1 }, a: 60 },
          { id: 'out', pairId: 'p1', slot: 1, name: '出口', center: { x: 700, y: 300 }, u: { x: 0, y: 1 }, n: { x: -1, y: 0 }, a: 60 },
        ],
      },
    ],
  }
}

describe('portal transform specification', () => {
  it('canonical frames map (2,-3) to (-3,2) and preserve speed', () => {
    const t = canonicalTable()
    const entry = t.portals![0].doors[0]
    const exit = t.portals![0].doors[1]
    const v = { x: 2, y: -3 }
    const out = portalVelocityTransform(v, entry, exit)
    expect(out.x).toBeCloseTo(-3, 12)
    expect(out.y).toBeCloseTo(2, 12)
    expect(Math.hypot(out.x, out.y)).toBeCloseTo(Math.hypot(2, 3), 12)
  })

  it('the full run teleports at the exact crossing, preserves s and logs both positions/time', () => {
    const t = canonicalTable()
    // Entry door at (400,300), u=(1,0), n=(0,1), a=60. Start below the door
    // (positive n side, y=360) moving up-right; cross y=300 at x = 400 + s.
    // v=(2,-3): from (400,360), t to y=300 is 20 s -> x = 440 -> s = 40.
    const state = createInitialState({ x: 400, y: 360 }, { x: 2, y: -3 })
    const engine = createEngine(t, state, { maxPortalTransits: 4 })
    // Advance exactly to the crossing instant: the portal resolves at t=20
    // with zero elapsed time, so the state is the exit state at t=20.
    advanceBy(engine, 20)
    const portalContact = state.contacts.find((c) => c.entityKind === 'portal')
    expect(portalContact).toBeTruthy()
    const p = portalContact!.portal!
    expect(p.s).toBeCloseTo(40, 9)
    expect(p.entryPoint.x).toBeCloseTo(440, 9)
    expect(p.entryPoint.y).toBeCloseTo(300, 9)
    // Exit center (700,300), u=(0,1): exit point = (700, 300 + s) = (700,340).
    expect(p.exitPoint.x).toBeCloseTo(700, 9)
    expect(p.exitPoint.y).toBeCloseTo(340, 9)
    // State relocated and reoriented at the same physical time (zero duration).
    expect(state.time).toBeCloseTo(20, 9)
    expect(state.pos.x).toBeCloseTo(700, 9)
    expect(state.pos.y).toBeCloseTo(340, 9)
    expect(state.vel.x).toBeCloseTo(-3, 9)
    expect(state.vel.y).toBeCloseTo(2, 9)
    // The event carries a physical time and door identity.
    expect(portalContact!.time).toBeCloseTo(20, 9)
    expect(p.entryDoorId).toBe('in')
    expect(p.exitDoorId).toBe('out')
    expect(p.portalIndex).toBe(0)
    expect(state.status).toBe('flying')
  })

  it('triggers only on the +n -> -n crossing through the open interval', () => {
    const t = canonicalTable()
    const door = t.portals![0].doors[0]
    // Below (positive side) moving up: trigger at t=20, s=40.
    const hit = solvePortalCrossing({ x: 400, y: 360 }, { x: 2, y: -3 }, door)
    expect(hit).not.toBeNull()
    expect(hit!.endpoint).toBe(false)
    // Back-side pass: start above (negative side) moving further up -> no trigger.
    const back = solvePortalCrossing({ x: 400, y: 240 }, { x: 2, y: -3 }, door)
    expect(back).toBeNull()
    // Crossing in the wrong direction (from negative side toward positive) -> no trigger.
    const wrongDir = solvePortalCrossing({ x: 400, y: 240 }, { x: 2, y: 3 }, door)
    expect(wrongDir).toBeNull()
    // Crossing at the endpoint s = +a is flagged endpoint (undetermined policy).
    const endpoint = solvePortalCrossing({ x: 400 + 60, y: 360 }, { x: 0, y: -10 }, door)
    expect(endpoint).not.toBeNull()
    expect(endpoint!.endpoint).toBe(true)
    // Just outside the interval misses.
    const outside = solvePortalCrossing({ x: 400 + 61, y: 360 }, { x: 0, y: -10 }, door)
    expect(outside).toBeNull()
  })

  it('the exit door zero-time re-cross is ignored but a later real crossing works', () => {
    const t = canonicalTable()
    // 20x the canonical velocity keeps the same frame math; crossing at t=1s.
    const state = createInitialState({ x: 400, y: 360 }, { x: 40, y: -60 })
    const engine = createEngine(t, state, { maxPortalTransits: 4 })
    advanceBy(engine, 1)
    const first = state.contacts.find((c) => c.entityKind === 'portal')!
    expect(first.portal!.s).toBeCloseTo(40, 9)
    expect(state.pos).toEqual({ x: 700, y: 340 })
    expect(state.vel).toEqual({ x: -60, y: 40 })
    // Advance further: no duplicate event for the exit door at t=0, and the
    // single traversal remains the only portal record so far.
    for (let i = 0; i < 60; i += 1) advanceBy(engine, 1 / 240)
    const events = state.contacts.filter((c) => c.entityKind === 'portal')
    expect(events.length).toBe(1)
    expect(events.some((c) => c.entityId === 'out')).toBe(false)
  })
})

describe('portal budget and cycle guards', () => {
  it('stops with portal-limit (budget) after exactly maxPortalTransits on the seed loop', () => {
    const level = createSeedLevels().find((l) => l.id === PORTAL_LOOP_LEVEL_ID)!
    const t = level.table
    const state = createInitialState(
      { x: level.emitter.x, y: level.emitter.y },
      { x: 0, y: -level.emitter.speed },
    )
    const engine = createEngine(t, state, { maxPortalTransits: 3, broadPhase: 'scan' })
    let guard = 0
    while (state.status === 'flying' && guard < 200000) {
      advanceBy(engine, 1 / 240)
      guard += 1
    }
    console.log('BUDGET RUN status=', state.status, 'transits=', state.portalTransits, 'time=', state.time.toFixed(3))
    console.log(
      state.contacts
        .map((c) =>
          c.entityKind === 'portal'
            ? `PORTAL#${c.portal!.portalIndex} ${c.portal!.doorNumber} s=${c.portal!.s.toFixed(2)} t=${c.time.toFixed(3)} -> exit(${c.portal!.exitPoint.x.toFixed(0)},${c.portal!.exitPoint.y.toFixed(0)}) v=(${c.outgoing.x.toFixed(0)},${c.outgoing.y.toFixed(0)})`
            : `${c.entityKind}/${c.entityName}@${c.time.toFixed(3)} p=(${c.point.x.toFixed(0)},${c.point.y.toFixed(0)})`,
        )
        .join('\n  '),
    )
    expect(state.portalTransits).toBe(3)
    expect(state.status).toBe('portal-limit')
    expect(state.limitReason).toContain('预算')
  })

  it('pauses with portal-cycle when the exact two-door loop repeats its entry state', () => {
    // Exact 45° plate chain closes the cycle: A(190,300) --canonical pair-->
    // B(770,300) v=(-700,0) -> R1 (600,300) turns down -> R2 (600,480)
    // turns left -> R3 (190,480) turns up -> A(190,300) with v=(0,-700)
    // again. The repeated entry key must pause as a cycle before the budget.
    const q = Math.SQRT1_2 * 72
    const t: Table = {
      width: 960,
      height: 600,
      exit: { center: { x: 906, y: 92 }, radius: 20 },
      obstacles: [
        { id: 'r1', kind: 'segment', name: 'R1', a: { x: 600 + q, y: 300 - q }, b: { x: 600 - q, y: 300 + q } },
        { id: 'r2', kind: 'segment', name: 'R2', a: { x: 600 + q, y: 480 - q }, b: { x: 600 - q, y: 480 + q } },
        { id: 'r3', kind: 'segment', name: 'R3', a: { x: 190 - q, y: 480 - q }, b: { x: 190 + q, y: 480 + q } },
      ],
      portals: [
        {
          id: 'p', name: '循环',
          doors: [
            { id: 'a', pairId: 'p', slot: 0, name: 'A', center: { x: 190, y: 300 }, u: { x: 1, y: 0 }, n: { x: 0, y: 1 }, a: 55 },
            { id: 'b', pairId: 'p', slot: 1, name: 'B', center: { x: 770, y: 300 }, u: { x: 0, y: 1 }, n: { x: -1, y: 0 }, a: 55 },
          ],
        },
      ],
    }
    expect(validateTablePortals(t)).toEqual([])
    const state = createInitialState({ x: 190, y: 400 }, { x: 0, y: -700 })
    const engine = createEngine(t, state, { maxPortalTransits: 50, broadPhase: 'scan' })
    let guard = 0
    while (state.status === 'flying' && guard < 200000) {
      advanceBy(engine, 1 / 240)
      guard += 1
    }
    console.log('CYCLE RUN status=', state.status, 'transits=', state.portalTransits, 'reason=', state.portalCycle?.reason)
    console.log(
      state.contacts
        .map((c) =>
          c.entityKind === 'portal'
            ? `PORTAL#${c.portal!.portalIndex} s=${c.portal!.s.toFixed(6)} t=${c.time.toFixed(3)} vin=(${c.incoming.x.toFixed(2)},${c.incoming.y.toFixed(2)})`
            : `${c.entityName}@${c.time.toFixed(3)}`,
        )
        .join('\n  '),
    )
    expect(state.status).toBe('portal-cycle')
    expect(state.portalCycle).toBeTruthy()
    // The cycle is detected on the second A entry (transit index 1).
    expect(state.portalTransits).toBe(2)
  })
})

describe('portal editing validation and chain composition', () => {
  it('rejects doors overlapping solid obstacles or the exit', () => {
    const t = canonicalTable()
    // Move entry door onto the exit disc at (900,560).
    t.portals![0].doors[0].center = { x: 900, y: 560 }
    const errors = validateTablePortals(t)
    expect(errors.some((e) => e.includes('出口'))).toBe(true)

    const t2 = canonicalTable()
    t2.obstacles.push({ id: 'wall-ish', kind: 'segment', name: '挡线', a: { x: 380, y: 300 }, b: { x: 420, y: 300 } })
    expect(validateTablePortals(t2).some((e) => e.includes('重叠'))).toBe(true)
  })

  it('createPortalPair builds equal-width canonical frames from a drag', () => {
    const pair = createPortalPair({
      id: 'p', name: 'p', doorAId: 'A', doorBId: 'B',
      aSegment: { a: { x: 100, y: 300 }, b: { x: 300, y: 300 } },
    })
    expect(pair.doors[0].a).toBeCloseTo(100, 9)
    expect(pair.doors[1].a).toBeCloseTo(100, 9)
    expect(pair.doors[0].u).toEqual({ x: 1, y: 0 })
    expect(pair.doors[0].n).toEqual({ x: 0, y: 1 })
    expect(pair.doors[1].u.x).toBeCloseTo(0, 9)
    expect(pair.doors[1].u.y).toBeCloseTo(1, 9)
    expect(pair.doors[1].n.x).toBeCloseTo(-1, 9)
    expect(pair.doors[1].n.y).toBeCloseTo(0, 9)
  })

  it('composed chain matrices agree with recorded per-door transforms and the guard rejects stale tokens', () => {
    const t = createSeedLevels().find((l) => l.id === PORTAL_LOOP_LEVEL_ID)!.table
    const state = createInitialState({ x: 190, y: 540 }, { x: 0, y: -700 })
    const engine = createEngine(t, state, { maxPortalTransits: 4, broadPhase: 'scan' })
    let guard = 0
    while (state.status === 'flying' && guard < 200000) {
      advanceBy(engine, 1 / 240)
      guard += 1
    }
    const chain = composeChainFromEvents(t, state.contacts)
    expect(chain.steps.length).toBe(state.portalTransits)
    expect(chain.speedRatio).toBeCloseTo(1, 9)

    const g = new ChainPrecomputeGuard<string>()
    const token1 = g.begin()
    const token2 = g.begin()
    expect(g.commit(token1, 'stale')).toBeNull()
    expect(g.commit(token2, 'fresh')).toBe('fresh')
    expect(g.current).toBe('fresh')
  })
})
