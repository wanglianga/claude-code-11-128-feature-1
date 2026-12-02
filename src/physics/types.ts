import type { Vec2 } from './geometry'

export type EntityKind = 'wall' | 'segment' | 'disc' | 'exit' | 'portal'

/** A finite, solid line segment. Walls and user obstacles share this shape. */
export interface SegmentEntity {
  id: string
  kind: 'wall' | 'segment'
  a: Vec2
  b: Vec2
  name?: string
}

/** A solid disc. The exit is a disc too, but it absorbs instead of reflecting. */
export interface DiscEntity {
  id: string
  kind: 'disc' | 'exit'
  center: Vec2
  radius: number
  name?: string
}

export type Obstacle = SegmentEntity | DiscEntity

export type AnyEntity = SegmentEntity | DiscEntity

export function isSegmentEntity(entity: AnyEntity): entity is SegmentEntity {
  return entity.kind === 'wall' || entity.kind === 'segment'
}

export function isDiscEntity(entity: AnyEntity): entity is DiscEntity {
  return entity.kind === 'disc' || entity.kind === 'exit'
}

/**
 * One directed portal door.
 *
 * The door is the finite segment `center ± a·u`, where `u` is the unit
 * tangent (the offset coordinate s) and `n` is the unit normal with
 * `u ⟂ n`. A crossing triggers only when the marble moves from the **positive
 * normal side** (`n·(p-center) > 0`) to the **negative side** through the
 * **open interval** `|s| < a`. Hitting either endpoint is left to the
 * parent task's undetermined policy; crossing from the back side never
 * triggers.
 */
export interface PortalDoor {
  id: string
  pairId: string
  /** 0 = first door of the pair, 1 = second door. */
  slot: 0 | 1
  name?: string
  center: Vec2
  /** Unit tangent; the entry hit is `center + s·u`. */
  u: Vec2
  /** Unit normal defining the directed trigger side. */
  n: Vec2
  /** Positive half-width; the two doors of a pair share the same value. */
  a: number
}

/** A paired pair of directed doors sharing one half-width. */
export interface PortalPair {
  id: string
  name: string
  doors: [PortalDoor, PortalDoor]
}

export interface EmitterSettings {
  x: number
  y: number
  angleDeg: number
  speed: number
}

export interface Table {
  width: number
  height: number
  obstacles: Obstacle[]
  exit: { center: Vec2; radius: number }
  /** Directed portal pairs (absent on documents created before this feature). */
  portals?: PortalPair[]
}

export interface Level {
  id: string
  name: string
  version: number
  description: string
  tag: 'direct' | 'bank' | 'dense' | 'portal'
  table: Table
  emitter: EmitterSettings
}

export interface Project {
  id: 'current'
  levelId: string
  levels: Level[]
  updatedAt: number
}

/** Full detail of one portal traversal, embedded in the unified log record. */
export interface PortalTransit {
  /** 0-based serial among portal traversals of this shot. */
  portalIndex: number
  pairId: string
  pairName: string
  entryDoorId: string
  exitDoorId: string
  entryLabel: string
  exitLabel: string
  /** Human door number, e.g. "循环门 · 门 A→门 B". */
  doorNumber: string
  /** Tangent offset at entry; the identical scalar is used at the exit. */
  s: number
  /** Shared half-width of the pair. */
  halfWidth: number
  entryPoint: Vec2
  exitPoint: Vec2
  /** Depth inside the current zero-time chain (0 = first transit at that instant). */
  chainDepth: number
}

export interface ContactRecord {
  /** Serial contact index, starting at 0 for the first contact of a shot. */
  index: number
  time: number
  entityId: string
  entityKind: EntityKind
  entityName: string
  point: Vec2
  normal: Vec2
  incoming: Vec2
  outgoing: Vec2
  tangent: boolean
  /** True when the contact ended the run successfully at the exit. */
  success: boolean
  /** Exact segment/disc intersection tests spent finding this contact. */
  exactTests: number
  /** Candidate entities visited by the broad phase. */
  broadPhaseCandidates: number
  /** Present when this log row is a portal traversal. */
  portal?: PortalTransit
}

export interface UndeterminedCandidate {
  entityId: string
  entityKind: EntityKind
  entityName: string
  time: number
  point: Vec2 | null
  normal: Vec2 | null
  reason: string
  tangent: boolean
}

export interface UndeterminedInfo {
  time: number
  reason: string
  candidates: UndeterminedCandidate[]
  /** Relative time span between the earliest and latest candidate (seconds). */
  windowSeconds: number
}

export type SimStatus =
  | 'flying'
  | 'undetermined'
  | 'won'
  | 'contact-limit'
  | 'portal-limit'
  | 'portal-cycle'

export interface PortalCycleInfo {
  time: number
  reason: string
  /** Ordered door numbers in the detected repeating chain/loop. */
  sequence: string[]
}

export interface SolverStats {
  exactTests: number
  broadPhaseCandidates: number
  events: number
  /** Exact portal-door crossing solves performed. */
  portalTests: number
}

export interface SimState {
  time: number
  pos: Vec2
  vel: Vec2
  status: SimStatus
  contacts: ContactRecord[]
  nextContactIndex: number
  undetermined: UndeterminedInfo | null
  stats: SolverStats
  /** Exclusion of the zero-time re-contact right after a reflection/tangent. */
  skipEntityId: string | null
  skipAtTime: number
  /** Same-surface re-contact is ignored only inside this time window (seconds). */
  skipWindow: number
  /** True when the shot begins strictly inside the exit and wins at t = 0. */
  startedInExit: boolean
  /** Set when the advance safety valve or a portal stop tripped. */
  limitReason: string | null
  /** Total portal traversals recorded in this shot. */
  portalTransits: number
  /** The exit door whose zero-time re-cross is ignored after a teleport. */
  skipPortalId: string | null
  /** Set when a repeated portal state / infinite chain is detected. */
  portalCycle: PortalCycleInfo | null
}

export type BroadPhase = 'scan' | 'bvh'

export interface EngineOptions {
  broadPhase: BroadPhase
  /** Fixed physical-time quantum used by play/step. Rendering never dictates physics. */
  tickSeconds: number
  /** Safety valve, not part of the physical model. */
  maxContactsPerTick: number
  /** Maximum portal traversals per run; reaching it stops with a budget verdict. */
  maxPortalTransits: number
}

export const DEFAULT_ENGINE_OPTIONS: EngineOptions = {
  broadPhase: 'bvh',
  tickSeconds: 1 / 240,
  maxContactsPerTick: 1024,
  maxPortalTransits: 12,
}

/** The contact time window from the task specification. */
export const CONTACT_TIME_TOLERANCE = 1e-9
/** Geometric tolerance used for boundary/endpoint/tangency classification. */
export const GEOMETRY_EPS = 1e-9
/** Parameter/time tolerance that identifies a re-contact at the same instant. */
export const ZERO_TIME_EPS = 1e-12

export interface ShotSummary {
  levelId: string
  levelName: string
  levelVersion: number
  time: number
  status: SimStatus
  contactCount: number
  portalCount: number
  stats: SolverStats
}

export interface SaveRecord {
  id: string
  createdAt: number
  label: string
  levelId: string
  levelName: string
  levelVersion: number
  table: Table
  emitter: EmitterSettings
  state: SimState
  options: EngineOptions
  /** Explicit flag: persisting a static layout is rejected because a shot snapshots the table at start. */
  snapshotFrozen: true
}

export interface ValidationIssue {
  severity: 'error' | 'warning'
  message: string
  entityId?: string
}

export function wallEntities(table: Table): SegmentEntity[] {
  const w = table.width
  const h = table.height
  return [
    { id: 'wall-top', kind: 'wall', name: '上边界', a: { x: 0, y: 0 }, b: { x: w, y: 0 } },
    { id: 'wall-right', kind: 'wall', name: '右边界', a: { x: w, y: 0 }, b: { x: w, y: h } },
    { id: 'wall-bottom', kind: 'wall', name: '下边界', a: { x: w, y: h }, b: { x: 0, y: h } },
    { id: 'wall-left', kind: 'wall', name: '左边界', a: { x: 0, y: h }, b: { x: 0, y: 0 } },
  ]
}

export function allEntities(table: Table): Array<SegmentEntity | DiscEntity> {
  const exitEntity: DiscEntity = {
    id: 'exit',
    kind: 'exit',
    name: '出口',
    center: table.exit.center,
    radius: table.exit.radius,
  }
  return [...wallEntities(table), ...table.obstacles, exitEntity]
}

export function entityName(entity: SegmentEntity | DiscEntity): string {
  if (entity.name) return entity.name
  return entity.kind === 'wall' ? entity.id : entity.id
}

export function cloneTable(table: Table): Table {
  return {
    width: table.width,
    height: table.height,
    exit: { center: { ...table.exit.center }, radius: table.exit.radius },
    obstacles: table.obstacles.map((o) =>
      isSegmentEntity(o)
        ? { ...o, a: { ...o.a }, b: { ...o.b } }
        : { ...o, center: { ...o.center } },
    ),
    portals: (table.portals ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      doors: p.doors.map((d) => ({
        ...d,
        center: { ...d.center },
        u: { ...d.u },
        n: { ...d.n },
      })) as [PortalDoor, PortalDoor],
    })),
  }
}

export function cloneEmitter(emitter: EmitterSettings): EmitterSettings {
  return { ...emitter }
}

export function cloneSimState(state: SimState): SimState {
  return {
    time: state.time,
    pos: { ...state.pos },
    vel: { ...state.vel },
    status: state.status,
    contacts: state.contacts.map((c) => ({
      ...c,
      point: { ...c.point },
      normal: { ...c.normal },
      incoming: { ...c.incoming },
      outgoing: { ...c.outgoing },
      portal: c.portal
        ? {
            ...c.portal,
            entryPoint: { ...c.portal.entryPoint },
            exitPoint: { ...c.portal.exitPoint },
          }
        : undefined,
    })),
    nextContactIndex: state.nextContactIndex,
    undetermined: state.undetermined
      ? {
          ...state.undetermined,
          candidates: state.undetermined.candidates.map((c) => ({
            ...c,
            point: c.point ? { ...c.point } : null,
            normal: c.normal ? { ...c.normal } : null,
          })),
        }
      : null,
    stats: {
      exactTests: state.stats.exactTests,
      broadPhaseCandidates: state.stats.broadPhaseCandidates,
      events: state.stats.events,
      portalTests: state.stats.portalTests ?? 0,
    },
    skipEntityId: state.skipEntityId,
    skipAtTime: state.skipAtTime,
    skipWindow: state.skipWindow,
    startedInExit: state.startedInExit,
    limitReason: state.limitReason,
    portalTransits: state.portalTransits ?? 0,
    skipPortalId: state.skipPortalId ?? null,
    portalCycle: state.portalCycle
      ? { time: state.portalCycle.time, reason: state.portalCycle.reason, sequence: [...state.portalCycle.sequence] }
      : null,
  }
}
