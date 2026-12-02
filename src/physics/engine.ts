import type {
  AnyEntity,
  BroadPhase,
  ContactRecord,
  DiscEntity,
  EngineOptions,
  SegmentEntity,
  SimState,
  SolverStats,
  Table,
  UndeterminedCandidate,
  UndeterminedInfo,
} from './types'
import {
  CONTACT_TIME_TOLERANCE,
  GEOMETRY_EPS,
  ZERO_TIME_EPS,
  allEntities,
} from './types'
import type { BroadPhaseIndex } from './space'
import { buildIndex } from './space'
import type { Vec2 } from './geometry'
import { distanceSq, length } from './geometry'
import type { RayHit } from './intersect'
import { isSegmentEntity } from './types'
import { insideEntity, rayDisc, raySegment, reflect } from './intersect'
import {
  pointOnPortalDoor,
  portalVelocityTransform,
  solvePortalCrossing,
  validateTablePortals,
  type PortalCross,
  type PortalDoor,
  type PortalPair,
} from './portals'

export interface Engine {
  table: Table
  readonly options: EngineOptions
  index: BroadPhaseIndex
  state: SimState
  /** Rebuild the spatial index after the table's geometry changed. */
  rebuildIndex(): void
  /** Swap the geometry wholesale and rebuild index bounds (drag/edit safe). */
  replaceTable(nextTable: Table): void
}

export function createEngine(
  table: Table,
  state: SimState,
  options: Partial<EngineOptions> = {},
): Engine {
  const merged: EngineOptions = {
    broadPhase: options.broadPhase ?? 'bvh',
    tickSeconds: options.tickSeconds ?? 1 / 240,
    maxContactsPerTick: options.maxContactsPerTick ?? 1024,
    maxPortalTransits: options.maxPortalTransits ?? 12,
  }
  const engine: Engine = {
    table,
    options: merged,
    index: buildIndex(table, merged.broadPhase),
    state,
    rebuildIndex() {
      engine.index = buildIndex(engine.table, engine.options.broadPhase)
    },
    replaceTable(nextTable: Table) {
      engine.table = nextTable
      engine.index = buildIndex(engine.table, engine.options.broadPhase)
    },
  }
  return engine
}

export function createInitialState(position: Vec2, velocity: Vec2): SimState {
  return {
    time: 0,
    pos: { x: position.x, y: position.y },
    vel: { x: velocity.x, y: velocity.y },
    status: 'flying',
    contacts: [],
    nextContactIndex: 0,
    undetermined: null,
    stats: { exactTests: 0, broadPhaseCandidates: 0, events: 0, portalTests: 0 },
    skipEntityId: null,
    skipAtTime: -Infinity,
    skipWindow: ZERO_TIME_EPS,
    startedInExit: false,
    limitReason: null,
    portalTransits: 0,
    skipPortalId: null,
    portalCycle: null,
  }
}

interface HitCandidate {
  kind: 'entity'
  entity: AnyEntity
  hit: RayHit
  /** True for an excluded zero-time re-contact of the just-hit surface. */
  recontact: boolean
}

interface PortalEventCandidate {
  kind: 'portal'
  door: PortalDoor
  pair: PortalPair
  hit: PortalCross
  /** True for the ignored zero-time re-cross of the just-exited door. */
  recontact: boolean
}

export type EventCandidate = HitCandidate | PortalEventCandidate

export interface NextContactResult {
  next: HitCandidate | null
  undetermined: UndeterminedInfo | null
  exactTests: number
  candidates: number
}

export interface NextEventResult {
  next: EventCandidate | null
  undetermined: UndeterminedInfo | null
  exactTests: number
  candidates: number
  portalTests: number
}

/**
 * Exact next-contact query over solid entities only. This is the original
 * broad-phase + analytic solve used by the diagnostics/broad-phase tests; the
 * unified query that also understands portals is {@link findNextEvent}.
 *
 * Every entity that the broad phase considers possible is tested with an
 * analytic ray/surface solve, so a fast marble can never cross a thin barrier
 * between two sampled positions. The earliest contact wins unless several
 * surfaces are touched within CONTACT_TIME_TOLERANCE, in which case the query
 * returns "undetermined" instead of picking an order.
 *
 * The one-shot `skipEntityId` excludes the immediately preceding surface's
 * zero-time re-contact (the marble starts exactly on it after a reflection).
 */
export function findNextContact(
  table: Table,
  state: SimState,
  index: BroadPhaseIndex,
): NextContactResult {
  const collected = collectEntityCandidates(table, state, index)
  const decision = decideEntityContact(collected)
  return {
    next: decision.next,
    undetermined: decision.undetermined,
    exactTests: collected.exactTests,
    candidates: collected.candidates,
  }
}

interface EntityCollection {
  real: HitCandidate[]
  excluded: HitCandidate[]
  exactTests: number
  candidates: number
}

function collectEntityCandidates(
  table: Table,
  state: SimState,
  index: BroadPhaseIndex,
): EntityCollection {
  const origin = state.pos
  const vel = state.vel
  const broad = vel.x === 0 && vel.y === 0 ? [] : index.candidates(origin, vel, computeHorizon(table, origin, vel))
  let exactTests = 0
  const real: HitCandidate[] = []
  const excluded: HitCandidate[] = []

  // The zero-time re-contact exclusion applies only while the marble still
  // sits on the surface it just left. Once the origin has moved off the
  // surface (any non-collinear departure), the recorded surface is a normal
  // target again. This makes a bounce exactly on a quantum boundary safe:
  // the next tick's first query starts at the surface and still excludes it.
  let skipEntityId: string | null = state.skipEntityId
  if (skipEntityId) {
    const skipEntity = allEntities(table).find((e) => e.id === skipEntityId)
    if (!skipEntity || !pointOnSurface(origin, skipEntity)) skipEntityId = null
  }

  for (const entity of broad) {
    exactTests += 1
    const hit = solveEntity(entity, origin, vel)
    if (!hit) continue
    // Query starts at t=0: hits slightly before 0 are floating-point
    // re-detections of the surface we are standing on.
    if (hit.t < -ZERO_TIME_EPS) continue
    if (hit.t < 0) hit.t = 0
    if (skipEntityId === entity.id) {
      excluded.push({ kind: 'entity', entity, hit, recontact: true })
      continue
    }
    real.push({ kind: 'entity', entity, hit, recontact: false })
  }
  return { real, excluded, exactTests, candidates: broad.length }
}

function decideEntityContact(collected: EntityCollection): {
  next: HitCandidate | null
  undetermined: UndeterminedInfo | null
} {
  const { real, excluded } = collected
  if (real.length === 0) return { next: null, undetermined: null }

  real.sort((a, b) => a.hit.t - b.hit.t)
  const nearest = real[0]
  const t0 = nearest.hit.t
  const nearSet = real.filter((h) => h.hit.t - t0 <= CONTACT_TIME_TOLERANCE)

  const reasons: string[] = []
  for (const h of nearSet) {
    if (h.hit.endpoint) reasons.push('线段端点命中：命中的是端点，法线方向不能确定')
    if (h.hit.indeterminateNormal) reasons.push('法线不能确定（共线或退化接触）')
  }
  const hasAmbiguous = nearSet.some((h) => h.hit.endpoint || h.hit.indeterminateNormal)

  if (nearSet.length > 1 && !hasAmbiguous) {
    reasons.push(
      `同一时刻（时间差 ≤ ${CONTACT_TIME_TOLERANCE} 秒）有 ${nearSet.length} 处接触，先后顺序未定`,
    )
  }

  // If the just-hit surface would be touched again at this same instant,
  // the only legally excludable one is that re-contact. Any *other* real
  // surface within 1e-9 s of the previous contact is a simultaneity case.
  if (excluded.length > 0 && t0 <= CONTACT_TIME_TOLERANCE) {
    reasons.push('上一处接触后 1e-9 秒内又发生接触，顺序不能确定')
    nearSet.push(...excluded)
  }

  if (reasons.length > 0) {
    const all = [...nearSet].sort((a, b) => a.hit.t - b.hit.t)
    const undetermined: UndeterminedInfo = {
      time: Math.min(...all.map((h) => h.hit.t)),
      reason: reasons[0],
      windowSeconds: Math.max(...all.map((h) => h.hit.t)) - Math.min(...all.map((h) => h.hit.t)),
      candidates: all.map<UndeterminedCandidate>((h) => ({
        entityId: h.entity.id,
        entityKind: h.entity.kind,
        entityName: labelOf(h.entity),
        time: h.hit.t,
        point: h.hit.point,
        normal: h.hit.normal,
        reason: h.recontact ? '刚发生的零时间接触（已按规则排除）' : reasons[0],
        tangent: h.hit.tangent,
      })),
    }
    return { next: null, undetermined }
  }

  return { next: nearest, undetermined: null }
}

/**
 * Unified exact next-event query: solid contacts (walls/segments/discs/exit)
 * plus directed portal crossings. Timing, endpoint/ambiguity and
 * simultaneity rules are shared so a portal gate and a solid surface at the
 * same instant are never silently ordered.
 *
 * The exit door of the most recent teleport is excluded as a zero-time
 * re-cross (the transform already sends the marble out through the positive
 * face); unlike solid re-contacts this exclusion is silent per the portal
 * specification — a later genuine crossing still triggers.
 */
export function findNextEvent(
  table: Table,
  state: SimState,
  index: BroadPhaseIndex,
): NextEventResult {
  const entities = collectEntityCandidates(table, state, index)
  const origin = state.pos
  const vel = state.vel

  let portalTests = 0
  const portalReal: PortalEventCandidate[] = []
  const portalExcluded: PortalEventCandidate[] = []

  let skipPortalId: string | null = state.skipPortalId
  if (skipPortalId) {
    const skipDoor = allPortalDoors(table).find((d) => d.id === skipPortalId)
    if (!skipDoor || !pointOnPortalDoor(origin, skipDoor)) skipPortalId = null
  }

  if (!(vel.x === 0 && vel.y === 0)) {
    for (const pair of table.portals ?? []) {
      for (const door of pair.doors) {
        portalTests += 1
        const hit = solvePortalCrossing(origin, vel, door, 0)
        if (!hit) continue
        if (hit.t < -ZERO_TIME_EPS) continue
        if (hit.t < 0) hit.t = 0
        if (skipPortalId === door.id) {
          portalExcluded.push({ kind: 'portal', door, pair, hit, recontact: true })
          continue
        }
        portalReal.push({ kind: 'portal', door, pair, hit, recontact: false })
      }
    }
  }

  const entityDecision = decideEntityContact(entities)

  // Merge the unambiguous entity nearest with portal candidates so the shared
  // tolerance/ambiguity logic can consider both families together.
  const entityReal = entities.real
  const allReal: EventCandidate[] = [...entityReal, ...portalReal]
  if (allReal.length === 0) {
    // Entity-only decision may still carry an undetermined verdict (e.g. the
    // nearest entity is an endpoint hit).
    return {
      next: null,
      undetermined: entityDecision.undetermined,
      exactTests: entities.exactTests,
      candidates: entities.candidates,
      portalTests,
    }
  }

  const timeOf = (c: EventCandidate): number => (c.kind === 'entity' ? c.hit.t : c.hit.t)
  allReal.sort((a, b) => timeOf(a) - timeOf(b))
  const nearest = allReal[0]
  const t0 = timeOf(nearest)
  const nearSet = allReal.filter((c) => timeOf(c) - t0 <= CONTACT_TIME_TOLERANCE)

  const reasons: string[] = []
  for (const c of nearSet) {
    if (c.kind === 'entity') {
      if (c.hit.endpoint) reasons.push('线段端点命中：命中的是端点，法线方向不能确定')
      if (c.hit.indeterminateNormal) reasons.push('法线不能确定（共线或退化接触）')
    } else {
      if (c.hit.endpoint) reasons.push(`传送门「${doorLabel(c.door)}」端点命中：开区间端点按未定处理`)
      if (c.hit.collinear) reasons.push(`传送门「${doorLabel(c.door)}」与轨迹共线：穿门时刻不能确定`)
    }
  }
  const hasAmbiguous = nearSet.some((c) =>
    c.kind === 'entity'
      ? c.hit.endpoint || c.hit.indeterminateNormal
      : c.hit.endpoint || c.hit.collinear,
  )

  if (nearSet.length > 1 && !hasAmbiguous) {
    reasons.push(
      `同一时刻（时间差 ≤ ${CONTACT_TIME_TOLERANCE} 秒）有 ${nearSet.length} 处事件，先后顺序未定`,
    )
  }

  // Solid zero-time re-contact keeps the existing simultaneity pause rule.
  if (entities.excluded.length > 0 && t0 <= CONTACT_TIME_TOLERANCE) {
    reasons.push('上一处接触后 1e-9 秒内又发生接触，顺序不能确定')
    for (const ex of entities.excluded) nearSet.push(ex)
  }
  // The exited portal door's zero-time re-cross is ignored outright (spec).
  void portalExcluded

  if (reasons.length > 0) {
    const all = [...nearSet].sort((a, b) => timeOf(a) - timeOf(b))
    const undetermined: UndeterminedInfo = {
      time: Math.min(...all.map(timeOf)),
      reason: reasons[0],
      windowSeconds: Math.max(...all.map(timeOf)) - Math.min(...all.map(timeOf)),
      candidates: all.map<UndeterminedCandidate>((c) => {
        if (c.kind === 'entity') {
          return {
            entityId: c.entity.id,
            entityKind: c.entity.kind,
            entityName: labelOf(c.entity),
            time: c.hit.t,
            point: c.hit.point,
            normal: c.hit.normal,
            reason: c.recontact ? '刚发生的零时间接触（已按规则排除）' : reasons[0],
            tangent: c.hit.tangent,
          }
        }
        return {
          entityId: c.door.id,
          entityKind: 'portal',
          entityName: `${c.pair.name} · ${doorLabel(c.door)}`,
          time: c.hit.t,
          point: c.hit.point,
          normal: { ...c.door.n },
          reason: c.recontact ? '出口门零时刻回穿（已忽略）' : reasons[0],
          tangent: false,
        }
      }),
    }
    return { next: null, undetermined, exactTests: entities.exactTests, candidates: entities.candidates, portalTests }
  }

  return {
    next: nearest,
    undetermined: null,
    exactTests: entities.exactTests,
    candidates: entities.candidates,
    portalTests,
  }
}

/** True when the point lies on the surface of the entity (boundary). */
function pointOnSurface(p: Vec2, entity: AnyEntity): boolean {
  if (!isSegmentEntity(entity)) {
    const d = Math.hypot(p.x - entity.center.x, p.y - entity.center.y)
    return Math.abs(d - entity.radius) <= 1e-7
  }
  const abx = entity.b.x - entity.a.x
  const aby = entity.b.y - entity.a.y
  const len = Math.hypot(abx, aby)
  if (len === 0) return false
  const u = ((p.x - entity.a.x) * abx + (p.y - entity.a.y) * aby) / (len * len)
  if (u < -1e-9 || u > 1 + 1e-9) return false
  const qx = entity.a.x + abx * u
  const qy = entity.a.y + aby * u
  return Math.hypot(p.x - qx, p.y - qy) <= 1e-7
}

function solveEntity(entity: AnyEntity, origin: Vec2, vel: Vec2): RayHit | null {
  if (entity.kind === 'wall' || entity.kind === 'segment') {
    return raySegment(origin, vel, entity as SegmentEntity, 0)
  }
  return rayDisc(origin, vel, entity as DiscEntity, 0)
}

function computeHorizon(table: Table, origin: Vec2, vel: Vec2): number {
  const speed = length(vel)
  if (speed === 0) return 0
  const diag = Math.hypot(table.width, table.height)
  const d = Math.hypot(origin.x - table.width / 2, origin.y - table.height / 2) + diag
  return (1.5 * d) / speed
}

function labelOf(entity: AnyEntity): string {
  if (entity.name) return entity.name
  if (entity.kind === 'wall') return '边界'
  if (entity.kind === 'exit') return '出口'
  if (entity.kind === 'disc') return '圆盘'
  return '线段'
}

export function doorLabel(door: PortalDoor): string {
  if (door.name) return door.name
  return door.slot === 0 ? '门 A' : '门 B'
}

export function allPortalDoors(table: Table): PortalDoor[] {
  return (table.portals ?? []).flatMap((p) => p.doors)
}

export function findPortalPair(table: Table, doorId: string): PortalPair | undefined {
  return (table.portals ?? []).find((p) => p.doors.some((d) => d.id === doorId))
}

export interface AdvanceResult {
  contact: ContactRecord | null
  undetermined: UndeterminedInfo | null
}

/**
 * Advances physical time by exactly dt seconds. Contacts are resolved at
 * their exact instants; the marble never tunnels through a thin segment,
 * because intersection is solved analytically rather than sampled.
 *
 * Portal traversals are resolved at the same exact instant with zero elapsed
 * time: position is relocated to the paired door at the same tangent offset s
 * and velocity is transformed by the directed basis map. Every traversal is
 * appended to the unified contact log as a `portal` record carrying the full
 * entry/exit detail, so the player can follow each door crossing.
 *
 * The render loop is irrelevant here: the caller supplies fixed physical
 * quanta. Repeated single-step requests advance the same total amount.
 */
export function advanceBy(engine: Engine, dt: number): AdvanceResult {
  const state = engine.state
  if (!(dt >= 0)) throw new Error('advanceBy requires dt >= 0')
  if (
    state.status === 'won' ||
    state.status === 'undetermined' ||
    state.status === 'contact-limit' ||
    state.status === 'portal-limit' ||
    state.status === 'portal-cycle'
  ) {
    return { contact: null, undetermined: state.undetermined }
  }
  if (dt === 0) return { contact: null, undetermined: null }

  const budget = engine.options.maxContactsPerTick
  const targetTime = state.time + dt
  let lastContact: ContactRecord | null = null
  let contactsThisTick = 0
  // Repeated-state detection for an infinite *zero-time* portal chain that
  // unfolds inside this single quantum. Keys describe the post-teleport state
  // the next query starts from; a repeat means the chain can never end.
  const chainKeys: string[] = []
  const chainSequence: string[] = []

  while (true) {
    const remaining = targetTime - state.time
    if (remaining <= ZERO_TIME_EPS) {
      // Finish the quantum without losing the sub-epsilon remainder. The
      // render loop never decides physics; only fixed quanta do.
      if (remaining > 0) state.pos = pointAhead(state.pos, state.vel, remaining)
      state.time = targetTime
      return { contact: lastContact, undetermined: null }
    }

    const result = findNextEvent(engine.table, state, engine.index)
    // The re-contact exclusion is released by the next query automatically
    // (findNextEvent drops it as soon as the marble has left the surface),
    // so no unconditional clearing happens here.
    state.stats.exactTests += result.exactTests
    state.stats.broadPhaseCandidates += result.candidates
    state.stats.portalTests += result.portalTests

    if (result.undetermined) {
      state.pos = pointAhead(state.pos, state.vel, result.undetermined.time)
      state.time += result.undetermined.time
      state.status = 'undetermined'
      state.undetermined = result.undetermined
      return { contact: lastContact, undetermined: result.undetermined }
    }
    if (!result.next) {
      // Closed tables always produce a wall hit within the horizon; this
      // branch only guards numerical corner cases.
      state.pos = pointAhead(state.pos, state.vel, remaining)
      state.time = targetTime
      return { contact: lastContact, undetermined: null }
    }

    const candidate = result.next
    const hitTime = eventTime(candidate)

    if (hitTime > remaining) {
      // Contact lies beyond this quantum boundary: coast to the boundary.
      state.pos = pointAhead(state.pos, state.vel, remaining)
      state.time = targetTime
      return { contact: lastContact, undetermined: null }
    }

    // Move exactly to the event instant.
    state.pos = pointAhead(state.pos, state.vel, hitTime)
    state.time += hitTime

    if (candidate.kind === 'portal') {
      const portalContact = resolvePortalTransit(engine, candidate, chainKeys, chainSequence)
      lastContact = portalContact
      contactsThisTick += 1
      // resolvePortalTransit may have entered the budget/cycle terminal state.
      if (engine.state.status !== 'flying') {
        return { contact: portalContact, undetermined: null }
      }
      if (contactsThisTick > budget) {
        state.status = 'contact-limit'
        state.limitReason = `单次推进超过 ${budget} 次接触（安全阀，不属于物理模型）`
        return { contact: portalContact, undetermined: null }
      }
      continue
    }

    const entity = candidate.entity
    const isExit = entity.kind === 'exit'
    const incoming: Vec2 = { x: state.vel.x, y: state.vel.y }
    let outgoing: Vec2 = incoming
    let success = false

    if (isExit) {
      success = true
    } else if (candidate.hit.tangent) {
      // A grazing disc touch is recorded but does not change velocity.
      outgoing = incoming
    } else {
      outgoing = reflect(incoming, candidate.hit.normal)
    }

    const contact: ContactRecord = {
      index: state.nextContactIndex,
      time: state.time,
      entityId: entity.id,
      entityKind: entity.kind,
      entityName: labelOf(entity),
      point: { x: state.pos.x, y: state.pos.y },
      normal: { x: candidate.hit.normal.x, y: candidate.hit.normal.y },
      incoming,
      outgoing,
      tangent: candidate.hit.tangent,
      success,
      exactTests: result.exactTests,
      broadPhaseCandidates: result.candidates,
    }
    state.contacts.push(contact)
    state.nextContactIndex += 1
    state.stats.events += 1
    lastContact = contact
    contactsThisTick += 1

    if (success) {
      state.status = 'won'
      return { contact, undetermined: null }
    }

    state.vel = outgoing
    // Exclude exactly this surface for the immediately following query.
    state.skipEntityId = entity.id
    state.skipAtTime = state.time

    if (contactsThisTick > budget) {
      state.status = 'contact-limit'
      state.limitReason = `单次推进超过 ${budget} 次接触（安全阀，不属于物理模型）`
      return { contact, undetermined: null }
    }
  }
}

function eventTime(c: EventCandidate): number {
  return c.kind === 'entity' ? c.hit.t : c.hit.t
}

/**
 * Applies one portal crossing: logs the full door event, relocates the marble
 * to the paired door at the same offset s, transforms the velocity, and runs
 * the budget / repeated-state guards. Returns the logged contact record.
 */
function resolvePortalTransit(
  engine: Engine,
  candidate: PortalEventCandidate,
  chainKeys: string[],
  chainSequence: string[],
): ContactRecord {
  const state = engine.state
  const entry = candidate.door
  const pair = candidate.pair
  const exit = pair.doors.find((d) => d.id !== entry.id) ?? pair.doors[0]

  const entryPoint: Vec2 = { x: state.pos.x, y: state.pos.y }
  // Use the solved offset when available; recompute from the exact point so
  // the logged s and the relocated exit are consistent to machine precision.
  const s = candidate.hit.s
  const exitPoint: Vec2 = {
    x: exit.center.x + s * exit.u.x,
    y: exit.center.y + s * exit.u.y,
  }
  const incoming: Vec2 = { x: state.vel.x, y: state.vel.y }
  const outgoing = portalVelocityTransform(incoming, entry, exit)
  const portalIndex = state.portalTransits
  const chainDepth = chainSequence.length
  const entryLabel = doorLabel(entry)
  const exitLabel = doorLabel(exit)
  const doorNumber = `${pair.name} · ${entryLabel}→${exitLabel}`

  const contact: ContactRecord = {
    index: state.nextContactIndex,
    time: state.time,
    entityId: entry.id,
    entityKind: 'portal',
    entityName: `${pair.name} · ${entryLabel}`,
    point: entryPoint,
    normal: { x: entry.n.x, y: entry.n.y },
    incoming,
    outgoing,
    tangent: false,
    success: false,
    exactTests: 0,
    broadPhaseCandidates: 0,
    portal: {
      portalIndex,
      pairId: pair.id,
      pairName: pair.name,
      entryDoorId: entry.id,
      exitDoorId: exit.id,
      entryLabel,
      exitLabel,
      doorNumber,
      s,
      halfWidth: entry.a,
      entryPoint: { ...entryPoint },
      exitPoint: { ...exitPoint },
      chainDepth,
    },
  }
  state.contacts.push(contact)
  state.nextContactIndex += 1
  state.stats.events += 1
  state.portalTransits += 1

  // Zero-duration teleport: relocate and reorient at the same physical time.
  state.pos = exitPoint
  state.vel = outgoing
  // The exit door's own zero-time re-cross is ignored by the next query.
  state.skipPortalId = exit.id

  chainSequence.push(doorNumber)

  // --- Infinite zero-time chain detection -------------------------------
  // The post-teleport state is the origin of the next query. A repeated key
  // inside the same time-instant burst proves a deterministic endless chain.
  const postKey = chainStateKey(exit.id, exitPoint, outgoing)
  if (chainKeys.includes(postKey)) {
    state.status = 'portal-cycle'
    state.portalCycle = {
      time: state.time,
      reason: `检测到无限零时间门链：门状态重复（${chainSequence.join(' → ')}），已暂停`,
      sequence: [...chainSequence],
    }
    state.limitReason = state.portalCycle.reason
    return contact
  }
  chainKeys.push(postKey)

  // --- Whole-run repeated portal state (positive-time loops) --------------
  // Identical entry door + offset + incoming velocity implies the same
  // deterministic future; pause as a cycle instead of burning the budget.
  const entryKey = chainStateKey(entry.id, entryPoint, incoming)
  const prior = state.contacts
    .slice(0, -1)
    .find((c) => c.entityKind === 'portal' && c.portal && chainStateKey(c.entityId, c.portal.entryPoint, c.incoming) === entryKey)
  if (prior) {
    state.status = 'portal-cycle'
    state.portalCycle = {
      time: state.time,
      reason: `检测到重复门状态：穿过「${doorNumber}」的位置偏移与入射速度与第 #${prior.index} 次穿门完全相同，球路将无限循环，已暂停`,
      sequence: state.contacts.filter((c) => c.entityKind === 'portal').map((c) => c.portal!.doorNumber),
    }
    state.limitReason = state.portalCycle.reason
    return contact
  }

  // --- Per-run portal budget (a budget stop, never "no solution"/win) ----
  if (state.portalTransits >= engine.options.maxPortalTransits) {
    state.status = 'portal-limit'
    state.limitReason = `单次运行穿门次数达到上限 ${engine.options.maxPortalTransits} 次：预算停止（不是无解，也不是成功）`
  }
  return contact
}

function chainStateKey(doorId: string, p: Vec2, v: Vec2): string {
  const q = (n: number) => Math.round(n * 1e9) / 1e9
  return `${doorId}|${q(p.x)},${q(p.y)}|${q(v.x)},${q(v.y)}`
}

function pointAhead(origin: Vec2, vel: Vec2, dt: number): Vec2 {
  return { x: origin.x + vel.x * dt, y: origin.y + vel.y * dt }
}

/** Validates the launch point against all solid entities, portals and the exit rule. */
export function validateLaunch(
  table: Table,
  pos: Vec2,
  vel: Vec2,
): { ok: boolean; errors: string[]; startsInExit: boolean } {
  const errors: string[] = []
  const eps = 1e-9
  if (pos.x < -eps || pos.x > table.width + eps || pos.y < -eps || pos.y > table.height + eps) {
    errors.push('发射点超出桌面范围')
  }
  if (vel.x === 0 && vel.y === 0) errors.push('发射速度不能为零')
  if (!(table.exit.radius > 0)) errors.push('出口半径必须为正数')
  const exitDist = Math.hypot(pos.x - table.exit.center.x, pos.y - table.exit.center.y)
  // Touching the exit is success; a launch point on or inside the exit wins
  // immediately (the exit is an absorbing disc, not a solid obstacle).
  const startsInExit = exitDist <= table.exit.radius + GEOMETRY_EPS
  for (const entity of allEntities(table)) {
    if (entity.kind === 'exit') continue
    if (entity.kind === 'disc' || entity.kind === 'segment') {
      const entityProblem = validateEntity(entity)
      if (entityProblem) errors.push(entityProblem)
    }
    if (insideEntity(pos, entity)) {
      errors.push(`发射点位于实体「${labelOf(entity)}」内部或其边界上`)
      break
    }
  }
  for (const problem of validateTablePortals(table)) errors.push(problem)
  return { ok: errors.length === 0, errors, startsInExit }
}

export function validateEntity(entity: SegmentEntity | DiscEntity): string | null {
  if (!isSegmentEntity(entity)) {
    if (!(entity.radius > 0)) return '圆盘半径必须为正数'
    if (!Number.isFinite(entity.center.x) || !Number.isFinite(entity.center.y)) return '圆盘中心坐标无效'
    return null
  }
  const d = Math.hypot(entity.b.x - entity.a.x, entity.b.y - entity.a.y)
  if (d < 1e-9) return '线段端点必须互不相同'
  if (
    !Number.isFinite(entity.a.x) ||
    !Number.isFinite(entity.a.y) ||
    !Number.isFinite(entity.b.x) ||
    !Number.isFinite(entity.b.y)
  ) {
    return '线段端点坐标无效'
  }
  return null
}

/** Compares the recorded bounce sequence for save/restore determinism. */
export function sameContactSequence(a: SimState, b: SimState): boolean {
  if (a.status !== b.status) return false
  if (a.contacts.length !== b.contacts.length) return false
  if (Math.abs(a.time - b.time) > CONTACT_TIME_TOLERANCE) return false
  return a.contacts.every((c, i) => {
    const d = b.contacts[i]
    return (
      c.index === d.index &&
      c.entityKind === d.entityKind &&
      c.tangent === d.tangent &&
      c.success === d.success &&
      Math.abs(c.time - d.time) <= CONTACT_TIME_TOLERANCE &&
      distanceSq(c.point, d.point) <= 1e-12 &&
      // Portal identity/order and transformed velocity must survive restore.
      portalRecordMatches(c, d)
    )
  })
}

function portalRecordMatches(a: ContactRecord, b: ContactRecord): boolean {
  if (a.entityKind !== 'portal' || b.entityKind !== 'portal') return true
  const pa = a.portal
  const pb = b.portal
  if (!pa || !pb) return false
  return (
    pa.pairId === pb.pairId &&
    pa.entryDoorId === pb.entryDoorId &&
    pa.exitDoorId === pb.exitDoorId &&
    pa.portalIndex === pb.portalIndex &&
    Math.abs(pa.s - pb.s) <= 1e-9 &&
    distanceSq(pa.entryPoint, pb.entryPoint) <= 1e-12 &&
    distanceSq(pa.exitPoint, pb.exitPoint) <= 1e-12 &&
    Math.abs(a.outgoing.x - b.outgoing.x) <= 1e-9 &&
    Math.abs(a.outgoing.y - b.outgoing.y) <= 1e-9
  )
}

export function statsOf(state: SimState): SolverStats {
  return { ...state.stats }
}

export function broadPhaseLabel(kind: BroadPhase): string {
  return kind === 'bvh' ? '空间哈希（稀疏精确求交）' : '逐个扫描（全量精确求交）'
}

// Re-exported portal validation so UI/editors can import everything engine-shaped.
export { validateTablePortals, validatePortalPair } from './portals'
