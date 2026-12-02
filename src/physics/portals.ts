import type { PortalDoor, PortalPair, Table } from './types'
import type { Vec2 } from './geometry'
import { dot, length, normalize, perp } from './geometry'
import { GEOMETRY_EPS, allEntities } from './types'

export type { PortalDoor, PortalPair } from './types'

type Door = PortalDoor
type Pair = PortalPair

/** Tolerance for orthonormality / equality checks on door frames. */
export const PORTAL_FRAME_EPS = 1e-6
/** Endpoint band (desk units) inside which a crossing counts as an endpoint hit. */
export const PORTAL_ENDPOINT_EPS = 1e-7

/** The finite directed segment of a door: center ± a·u. */
export function doorEndpoints(door: Door): { a: Vec2; b: Vec2 } {
  return {
    a: { x: door.center.x - door.a * door.u.x, y: door.center.y - door.a * door.u.y },
    b: { x: door.center.x + door.a * door.u.x, y: door.center.y + door.a * door.u.y },
  }
}

/** Tangent offset s of point p relative to the door center along u. */
export function offsetS(p: Vec2, door: Door): number {
  return dot({ x: p.x - door.center.x, y: p.y - door.center.y }, door.u)
}

/** Point on a door at tangent offset s: center + s·u. */
export function pointAtS(door: Door, s: number): Vec2 {
  return { x: door.center.x + s * door.u.x, y: door.center.y + s * door.u.y }
}

/** True when p lies on the door's finite segment (used for re-contact release). */
export function pointOnPortalDoor(p: Vec2, door: Door, tol = 1e-7): boolean {
  const s = offsetS(p, door)
  if (s < -door.a - tol || s > door.a + tol) return false
  const q = pointAtS(door, Math.max(-door.a, Math.min(door.a, s)))
  return Math.hypot(p.x - q.x, p.y - q.y) <= tol
}

/**
 * The specified portal velocity map:
 *
 *   v' = (v·u_entry)·u_exit − (v·n_entry)·n_exit
 *
 * The tangential component is carried over unchanged (in the exit frame);
 * the normal component changes sign, which makes the ball leave through the
 * exit door's positive-normal face. Because (u,n) are orthonormal, speed
 * magnitude is exactly preserved.
 *
 * Canonical check: entry u=(1,0), n=(0,1); exit u=(0,1), n=(-1,0);
 * v=(2,-3) -> (2)·(0,1) − (−3)·(−1,0) = (−3, 2).
 */
export function portalVelocityTransform(v: Vec2, entry: Door, exit: Door): Vec2 {
  const tu = dot(v, entry.u)
  const tn = dot(v, entry.n)
  return {
    x: cleanSignedZero(tu * exit.u.x - tn * exit.n.x),
    y: cleanSignedZero(tu * exit.u.y - tn * exit.n.y),
  }
}

/** Normalize signed zero (e.g. -1e-16 from trig) to +0 for clean logs/state. */
function cleanSignedZero(n: number): number {
  return Object.is(n, -0) || (Math.abs(n) < 1e-12 && n === 0) ? 0 : n
}

/** Speed conservation check used by tests and self-checks. */
export function portalTransformPreservesSpeed(v: Vec2, entry: Door, exit: Door, eps = 1e-9): boolean {
  const out = portalVelocityTransform(v, entry, exit)
  return Math.abs(length(out) - length(v)) <= eps * Math.max(1, length(v))
}

export interface PortalCross {
  /** Ray parameter in seconds: p(t) = origin + vel·t. */
  t: number
  /** Exact crossing point on the door line. */
  point: Vec2
  /** Tangent offset s at the crossing (entry coordinate, preserved on exit). */
  s: number
  /** True when the crossing lands exactly at |s| ≈ a (parent-task undecided rule). */
  endpoint: boolean
  /** True when the ray runs along the door line (unique instant undefined). */
  collinear: boolean
  /** Crossing direction sign of v·n; −1 = +n side → −n side (the trigger). */
  direction: 1 | -1
}

/**
 * Analytic directed crossing solve for one portal door.
 *
 * Returns a hit only for a crossing from the positive-normal side to the
 * negative-normal side through the door's interval. Endpoint crossings are
 * returned with `endpoint: true` so the engine can apply the parent task's
 * undetermined pause; back-side (−n → +n) crossings return null; motion
 * parallel to the door line returns a collinear flag when it overlaps.
 */
export function solvePortalCrossing(
  origin: Vec2,
  vel: Vec2,
  door: Door,
  minT = 0,
): PortalCross | null {
  const d0 = dot({ x: origin.x - door.center.x, y: origin.y - door.center.y }, door.n)
  const dn = dot(vel, door.n)
  const sceneScale = Math.max(1, door.a)

  if (Math.abs(dn) < 1e-15) {
    // Motion parallel to the door's normal? No — dn is the normal rate;
    // |dn| ~ 0 means motion is parallel to the door line (along u).
    if (Math.abs(d0) > GEOMETRY_EPS * sceneScale) return null
    // Collinear with the door line. If the trajectory overlaps the interval
    // there is no unique crossing instant: report ambiguous collinear hit at
    // the earliest in-window parameter.
    const du = dot(vel, door.u)
    if (Math.abs(du) < 1e-15) return null
    const s0 = offsetS(origin, door)
    // s(t) = s0 + du·t; find t range where |s(t)| <= a.
    const tPlus = (-door.a - s0) / du
    const tMinus = (door.a - s0) / du
    const tLo = Math.min(tPlus, tMinus)
    const tHi = Math.max(tPlus, tMinus)
    if (tHi < minT - ZERO_EPS) return null
    const t = Math.max(minT, tLo)
    if (t > tHi + ZERO_EPS) return null
    const point = { x: origin.x + vel.x * t, y: origin.y + vel.y * t }
    return { t, point, s: offsetS(point, door), endpoint: false, collinear: true, direction: -1 }
  }

  // Forward +n → −n crossing requires dn < 0 (moving toward the negative side).
  if (dn >= 0) {
    // dn > 0 moves toward the positive side; any line crossing ahead is a
    // back-side (− → +) pass that must not trigger. At d0 ≈ 0 with dn > 0
    // the ball is leaving through the positive face (the exit-door case).
    return null
  }

  const t = -d0 / dn
  if (!(t >= minT - ZERO_EPS)) return null
  const tt = Math.max(t, minT)
  const point = { x: origin.x + vel.x * tt, y: origin.y + vel.y * tt }
  const s = offsetS(point, door)

  const endpointTol = PORTAL_ENDPOINT_EPS * sceneScale
  if (s < -door.a - endpointTol || s > door.a + endpointTol) return null
  const endpoint = Math.abs(door.a - Math.abs(s)) <= endpointTol

  return { t: tt, point, s, endpoint, collinear: false, direction: -1 }
}

const ZERO_EPS = 1e-12

/** Builds an orthonormal directed frame from a tangent angle (canvas convention). */
export function frameFromAngle(angleDeg: number): { u: Vec2; n: Vec2 } {
  const rad = (angleDeg * Math.PI) / 180
  const u = cleanZero(normalize({ x: Math.cos(rad), y: Math.sin(rad) }))
  // n = perp(u) = (-u.y, u.x), matching the task's canonical frames.
  const n = cleanZero(normalize(perp(u)))
  return { u, n }
}

/** Maps signed zero components to +0 so frames compare/serialize cleanly. */
function cleanZero(v: Vec2): Vec2 {
  return { x: Object.is(v.x, -0) ? 0 : v.x, y: Object.is(v.y, -0) ? 0 : v.y }
}

/** Creates a door with a validated/normalized frame. */
export function createPortalDoor(input: {
  id: string
  pairId: string
  slot: 0 | 1
  center: Vec2
  angleDeg?: number
  u?: Vec2
  n?: Vec2
  a: number
  name?: string
}): Door {
  let u: Vec2
  let n: Vec2
  if (input.u && input.n) {
    u = normalize(input.u)
    n = normalize(input.n)
    // Re-orthogonalize n against u while preserving its directed side:
    // n := normalize(n - (n·u)u).
    const proj = dot(n, u)
    n = normalize({ x: n.x - proj * u.x, y: n.y - proj * u.y })
  } else {
    const frame = frameFromAngle(input.angleDeg ?? 0)
    u = frame.u
    n = frame.n
  }
  return {
    id: input.id,
    pairId: input.pairId,
    slot: input.slot,
    name: input.name,
    center: { x: input.center.x, y: input.center.y },
    u,
    n,
    a: Math.max(1, input.a),
  }
}

/**
 * Creates a complete pair. Door A follows the dragged segment (center = mid,
 * u along drag, a = half length); door B is auto-placed at `preferredCenter`
 * (or offset from A) with the canonical rotated frame u_B = n_A,
 * n_B = −u_A — exactly the task's example basis when A is horizontal.
 */
export function createPortalPair(input: {
  id: string
  name: string
  doorAId: string
  doorBId: string
  aSegment: { a: Vec2; b: Vec2 }
  centerB?: Vec2
  angleBDeg?: number
}): Pair {
  const { a: pa, b: pb } = input.aSegment
  const dx = pb.x - pa.x
  const dy = pb.y - pa.y
  const len = Math.hypot(dx, dy)
  const centerA = { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 }
  const angleA = (Math.atan2(dy, dx) * 180) / Math.PI
  const a = Math.max(8, len / 2)
  const doorA = createPortalDoor({
    id: input.doorAId,
    pairId: input.id,
    slot: 0,
    center: centerA,
    angleDeg: angleA,
    a,
    name: '门 A',
  })
  const centerB = input.centerB ?? { x: centerA.x + 300, y: centerA.y }
  const angleB = input.angleBDeg ?? angleA + 90
  const doorB = createPortalDoor({
    id: input.doorBId,
    pairId: input.id,
    slot: 1,
    center: centerB,
    angleDeg: angleB,
    a,
    name: '门 B',
  })
  return { id: input.id, name: input.name, doors: [doorA, doorB] }
}

// ---------------------------------------------------------------------------
// Validation / edit-time rejection
// ---------------------------------------------------------------------------

function pointSegmentDistance(p: Vec2, a: Vec2, b: Vec2): number {
  const abx = b.x - a.x
  const aby = b.y - a.y
  const len2 = abx * abx + aby * aby
  let t = len2 === 0 ? 0 : ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t))
}

/** Proper segment-segment intersection (including touching endpoints). */
export function segmentsIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2, eps = 1e-9): boolean {
  const r = { x: b.x - a.x, y: b.y - a.y }
  const s = { x: d.x - c.x, y: d.y - c.y }
  const rxs = r.x * s.y - r.y * s.x
  const qp = { x: c.x - a.x, y: c.y - a.y }
  if (Math.abs(rxs) < eps) {
    // Parallel or collinear: overlap if any endpoint lies on the other segment.
    return (
      pointSegmentDistance(a, c, d) <= eps ||
      pointSegmentDistance(b, c, d) <= eps ||
      pointSegmentDistance(c, a, b) <= eps ||
      pointSegmentDistance(d, a, b) <= eps
    )
  }
  const t = (qp.x * s.y - qp.y * s.x) / rxs
  const u = (qp.x * r.y - qp.y * r.x) / rxs
  return t >= -eps && t <= 1 + eps && u >= -eps && u <= 1 + eps
}

/** Distance from a disc center to a door segment. */
export function doorDiscOverlap(door: Door, center: Vec2, radius: number, clearance = 1e-6): boolean {
  const { a, b } = doorEndpoints(door)
  return pointSegmentDistance(center, a, b) <= radius + clearance
}

/**
 * Validates one pair against the whole table. Returns human-readable errors;
 * an empty array means the pair may be committed.
 *
 * Rules: finite coordinates; orthonormal frames; positive half-width shared
 * by both doors; doors inside the table; and no overlap with any solid
 * entity (walls, user segments/discs) or the absorbing exit disc.
 */
export function validatePortalPair(pair: Pair, table: Table): string[] {
  const errors: string[] = []
  const [d0, d1] = pair.doors
  const checkDoor = (door: Door, tag: string) => {
    if (!Number.isFinite(door.center.x) || !Number.isFinite(door.center.y)) {
      errors.push(`${pair.name}${tag}：中心坐标无效`)
      return
    }
    if (!(door.a > 0) || !Number.isFinite(door.a)) {
      errors.push(`${pair.name}${tag}：半宽 a 必须为正数`)
    }
    const ul = length(door.u)
    const nl = length(door.n)
    if (Math.abs(ul - 1) > PORTAL_FRAME_EPS || Math.abs(nl - 1) > PORTAL_FRAME_EPS) {
      errors.push(`${pair.name}${tag}：切向 u 与法向 n 必须是单位向量`)
    }
    if (Math.abs(dot(door.u, door.n)) > PORTAL_FRAME_EPS) {
      errors.push(`${pair.name}${tag}：切向 u 与法向 n 必须相互垂直`)
    }
    const { a, b } = doorEndpoints(door)
    for (const [label, p] of [['A端', a], ['B端', b]] as Array<[string, Vec2]>) {
      if (p.x < -1e-6 || p.y < -1e-6 || p.x > table.width + 1e-6 || p.y > table.height + 1e-6) {
        errors.push(`${pair.name}${tag}${label} 超出桌面范围（中心 ${door.center.x.toFixed(0)},${door.center.y.toFixed(0)}，半宽 ${door.a.toFixed(0)}）`)
        break
      }
    }
    // Overlap with every solid entity and the exit.
    for (const entity of allEntities(table)) {
      if (entity.kind === 'disc' || entity.kind === 'exit') {
        if (doorDiscOverlap(door, entity.center, entity.radius)) {
          errors.push(`${pair.name}${tag} 与${entity.kind === 'exit' ? '出口' : '实心圆盘'}「${entity.name ?? entity.id}」重叠，编辑已拒绝`)
        }
      } else {
        const seg = entity as { a: Vec2; b: Vec2; name?: string; id: string; kind: string }
        const ep = doorEndpoints(door)
        if (segmentsIntersect(ep.a, ep.b, seg.a, seg.b)) {
          errors.push(`${pair.name}${tag} 与实体线段「${seg.name ?? seg.id}」重叠，编辑已拒绝`)
        }
      }
    }
  }
  checkDoor(d0, '·门 A')
  checkDoor(d1, '·门 B')
  if (Math.abs(d0.a - d1.a) > PORTAL_FRAME_EPS) {
    errors.push(`${pair.name}：同一对两扇门的半宽 a 必须相同（A=${d0.a.toFixed(2)}，B=${d1.a.toFixed(2)}）`)
  }
  return errors
}

/** Validates every portal pair on a table (used by launch and save guards). */
export function validateTablePortals(table: Table): string[] {
  const errors: string[] = []
  const ids = new Set<string>()
  for (const pair of table.portals ?? []) {
    if (!pair.id) errors.push('存在缺少 id 的传送门对')
    for (const door of pair.doors) {
      if (ids.has(door.id)) errors.push(`传送门 id 重复：${door.id}`)
      ids.add(door.id)
      if (door.pairId !== pair.id) errors.push(`传送门「${door.id}」的 pairId 与所属对不一致`)
    }
    errors.push(...validatePortalPair(pair, table))
  }
  return errors
}

// ---------------------------------------------------------------------------
// Composed rigid transforms for repeated portal chains (optional fast path).
//
// Each transit is an isometry of the velocity frame plus an offset mapping
// of the crossing scalar s. Composing a sequence yields one linear map
// M_chain on velocities and the chained s mapping. The direct per-door engine
// remains the authoritative executor; this module lets a precomputed chain
// be expanded back into every door number / entry-exit position / time and
// parity-checked against the direct run.
// ---------------------------------------------------------------------------

/** 2x2 matrix of the velocity map v' = M v, stored row-major. */
export interface PortalMatrix {
  m00: number
  m01: number
  m10: number
  m11: number
}

export function portalVelocityMatrix(entry: Door, exit: Door): PortalMatrix {
  // M = u_out ⊗ u_in − n_out ⊗ n_in
  return {
    m00: exit.u.x * entry.u.x - exit.n.x * entry.n.x,
    m01: exit.u.x * entry.u.y - exit.n.x * entry.n.y,
    m10: exit.u.y * entry.u.x - exit.n.y * entry.n.x,
    m11: exit.u.y * entry.u.y - exit.n.y * entry.n.y,
  }
}

export function applyMatrix(m: PortalMatrix, v: Vec2): Vec2 {
  return { x: m.m00 * v.x + m.m01 * v.y, y: m.m10 * v.x + m.m11 * v.y }
}

/** Compose matrices: returns M_first then M_second applied (M2 ∘ M1). */
export function composeMatrices(first: PortalMatrix, second: PortalMatrix): PortalMatrix {
  return {
    m00: second.m00 * first.m00 + second.m01 * first.m10,
    m01: second.m00 * first.m01 + second.m01 * first.m11,
    m10: second.m10 * first.m00 + second.m11 * first.m10,
    m11: second.m10 * first.m01 + second.m11 * first.m11,
  }
}

export interface ChainStep {
  pairId: string
  pairName: string
  entryDoorId: string
  exitDoorId: string
  entryLabel: string
  exitLabel: string
  /** Physical time of this crossing (seconds), when known from direct expansion. */
  time: number
  /** Crossing offset s at the entry. */
  s: number
  entryPoint: Vec2
  exitPoint: Vec2
  incoming: Vec2
  outgoing: Vec2
}

/**
 * A fully expanded chain: the composed velocity matrix and every step with
 * its door identities, positions and physical time. Used to prove the
 * synthesized transform agrees with the per-door execution.
 */
export interface ComposedChain {
  steps: ChainStep[]
  velocityMatrix: PortalMatrix
  /** Speed ratio after the whole chain (always 1 for legal portal maps). */
  speedRatio: number
}

/**
 * Re-derives the composed chain from recorded direct events. Each recorded
 * transit already contains the exact per-door transform; this composes the
 * matrices independently from the door frames and checks the recorded
 * outgoing velocity matches the composed map step by step.
 */
export function composeChainFromEvents(
  table: Table,
  events: Array<{
    time: number
    entityId: string
    incoming: Vec2
    outgoing: Vec2
    portal?: {
      pairId: string
      pairName: string
      entryDoorId: string
      exitDoorId: string
      entryLabel: string
      exitLabel: string
      s: number
      entryPoint: Vec2
      exitPoint: Vec2
    }
  }>,
): ComposedChain {
  const steps: ChainStep[] = []
  let matrix: PortalMatrix = { m00: 1, m01: 0, m10: 0, m11: 1 }
  let speed0 = 0
  for (const ev of events) {
    const p = ev.portal
    if (!p) continue
    const pair = table.portals?.find((x) => x.id === p.pairId)
    const entry = pair?.doors.find((d) => d.id === p.entryDoorId)
    const exit = pair?.doors.find((d) => d.id === p.exitDoorId)
    if (!pair || !entry || !exit) continue
    if (speed0 === 0) speed0 = length(ev.incoming)
    const stepMatrix = portalVelocityMatrix(entry, exit)
    matrix = composeMatrices(matrix, stepMatrix)
    // Independent matrix prediction must equal the recorded transform.
    const predicted = applyMatrix(stepMatrix, ev.incoming)
    if (Math.hypot(predicted.x - ev.outgoing.x, predicted.y - ev.outgoing.y) > 1e-7) {
      throw new Error(
        `门链合成校验失败：${p.pairName} ${p.entryLabel}→${p.exitLabel} 的速度与刚性变换不一致`,
      )
    }
    steps.push({
      pairId: p.pairId,
      pairName: p.pairName,
      entryDoorId: p.entryDoorId,
      exitDoorId: p.exitDoorId,
      entryLabel: p.entryLabel,
      exitLabel: p.exitLabel,
      time: ev.time,
      s: p.s,
      entryPoint: { ...p.entryPoint },
      exitPoint: { ...p.exitPoint },
      incoming: { ...ev.incoming },
      outgoing: { ...ev.outgoing },
    })
  }
  const lastOut = steps.length ? steps[steps.length - 1].outgoing : { x: 0, y: 0 }
  return { steps, velocityMatrix: matrix, speedRatio: speed0 > 0 ? length(lastOut) / speed0 : 1 }
}

/**
 * Generation-guarded asynchronous precompute helper. A stale result from a
 * previous table/chain generation must never be applied: callers tokenize each
 * request with `begin()` and only commit if the token is still current. This
 * is the structural guard for "旧预计算晚到" (old precomputation arriving
 * late); the live engine itself is synchronous on a frozen table snapshot.
 */
export class ChainPrecomputeGuard<T> {
  private generation = 0
  private latest: { token: number; value: T } | null = null

  begin(): number {
    this.generation += 1
    return this.generation
  }

  /** Returns the value only when `token` is the newest generation. */
  commit(token: number, value: T): T | null {
    if (token !== this.generation) return null
    this.latest = { token, value }
    return value
  }

  get current(): T | null {
    return this.latest?.value ?? null
  }

  reset(): void {
    this.generation += 1
    this.latest = null
  }
}
