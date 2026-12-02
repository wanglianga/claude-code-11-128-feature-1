import type { Level, Obstacle, Table, EmitterSettings, SegmentEntity, DiscEntity, PortalDoor, PortalPair } from '../physics/types'
import { cloneTable, isSegmentEntity } from '../physics/types'
import type { Vec2 } from '../physics/geometry'
import { uid, normalize } from '../physics/geometry'
import { createPortalPair, doorEndpoints, frameFromAngle, validateTablePortals } from '../physics/portals'

export function cloneLevel(level: Level): Level {
  return {
    ...level,
    table: cloneTable(level.table),
    emitter: { ...level.emitter },
  }
}

/** Bumps the level version so saved shots can be recognized as older. */
export function bumpVersion(level: Level): Level {
  return { ...level, version: level.version + 1 }
}

export function findObstacle(level: Level, id: string): Obstacle | undefined {
  return level.table.obstacles.find((o) => o.id === id)
}

export function updateObstacle(level: Level, id: string, patch: Record<string, unknown>): Level {
  return {
    ...level,
    table: {
      ...level.table,
      obstacles: level.table.obstacles.map((obstacle) =>
        obstacle.id === id ? ({ ...obstacle, ...patch } as Obstacle) : obstacle,
      ),
    },
  }
}

export function moveObstacleBy(level: Level, id: string, dx: number, dy: number): Level {
  return {
    ...level,
    table: {
      ...level.table,
      obstacles: level.table.obstacles.map((obstacle) => {
        if (obstacle.id !== id) return obstacle
        if (isSegmentEntity(obstacle)) {
          return {
            ...obstacle,
            a: { x: obstacle.a.x + dx, y: obstacle.a.y + dy },
            b: { x: obstacle.b.x + dx, y: obstacle.b.y + dy },
          }
        }
        return { ...obstacle, center: { x: obstacle.center.x + dx, y: obstacle.center.y + dy } }
      }),
    },
  }
}

export function clampPointToTable(p: Vec2, table: Table): Vec2 {
  return {
    x: Math.min(table.width, Math.max(0, p.x)),
    y: Math.min(table.height, Math.max(0, p.y)),
  }
}

export function addSegment(level: Level, a: Vec2, b: Vec2): { level: Level; id: string } {
  const id = uid()
  const seg: SegmentEntity = {
    id,
    kind: 'segment',
    name: '线段',
    a: clampPointToTable(a, level.table),
    b: clampPointToTable(b, level.table),
  }
  return {
    id,
    level: {
      ...level,
      table: { ...level.table, obstacles: [...level.table.obstacles, seg] },
    },
  }
}

export function addDisc(level: Level, center: Vec2, radius: number): { level: Level; id: string } {
  const id = uid()
  const disc: DiscEntity = {
    id,
    kind: 'disc',
    name: '圆盘',
    center: clampPointToTable(center, level.table),
    radius: Math.max(1, radius),
  }
  return {
    id,
    level: {
      ...level,
      table: { ...level.table, obstacles: [...level.table.obstacles, disc] },
    },
  }
}

export function removeObstacle(level: Level, id: string): Level {
  return {
    ...level,
    table: { ...level.table, obstacles: level.table.obstacles.filter((o) => o.id !== id) },
  }
}

export function setEmitter(level: Level, emitter: EmitterSettings): Level {
  const next = clampEmitter(emitter, level.table)
  if (
    next.x === level.emitter.x &&
    next.y === level.emitter.y &&
    next.angleDeg === level.emitter.angleDeg &&
    next.speed === level.emitter.speed
  ) {
    return level
  }
  return { ...level, emitter: next }
}

export function clampEmitter(emitter: EmitterSettings, table: Table): EmitterSettings {
  const p = clampPointToTable({ x: emitter.x, y: emitter.y }, table)
  return {
    x: round1(p.x),
    y: round1(p.y),
    angleDeg: round1(normalizeAngle(emitter.angleDeg)),
    speed: round1(Math.min(4000, Math.max(1, emitter.speed))),
  }
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

export function normalizeAngle(deg: number): number {
  let d = deg % 360
  if (d < 0) d += 360
  return d
}

export function setExit(level: Level, center: Vec2, radius: number): Level {
  return {
    ...level,
    table: {
      ...level.table,
      exit: { center: clampPointToTable(center, level.table), radius: Math.max(1, radius) },
    },
  }
}

export function renameLevel(level: Level, name: string): Level {
  return { ...level, name }
}

export interface HitResult {
  type:
    | 'endpoint-a'
    | 'endpoint-b'
    | 'segment-body'
    | 'disc-center'
    | 'disc-radius'
    | 'exit'
    | 'emitter'
    | 'emitter-angle'
    | 'portal-endpoint'
    | 'portal-body'
    | 'portal-center'
    | 'none'
  id?: string
  /** Portal pair id for portal hit results. */
  pairId?: string
  /** Which symmetric endpoint handle: the C−a·u end ('minus') or C+a·u ('plus'). */
  which?: 'plus' | 'minus'
}

/** Hit test in desk coordinates. `handleR` is expressed in desk units. */
export function hitTest(
  level: Level,
  p: Vec2,
  handleR: number,
  selection: { type: string; id?: string },
): HitResult {
  const emitter = level.emitter
  const rad = (emitter.angleDeg * Math.PI) / 180
  const angleHandle = {
    x: emitter.x + Math.cos(rad) * 90,
    y: emitter.y + Math.sin(rad) * 90,
  }
  if (Math.hypot(p.x - angleHandle.x, p.y - angleHandle.y) <= handleR) {
    return { type: 'emitter-angle' }
  }
  if (Math.hypot(p.x - emitter.x, p.y - emitter.y) <= Math.max(handleR, 9)) {
    return { type: 'emitter' }
  }

  if (selection.id) {
    const selected = findObstacle(level, selection.id)
    if (selected && isSegmentEntity(selected)) {
      if (Math.hypot(p.x - selected.a.x, p.y - selected.a.y) <= handleR) {
        return { type: 'endpoint-a', id: selected.id }
      }
      if (Math.hypot(p.x - selected.b.x, p.y - selected.b.y) <= handleR) {
        return { type: 'endpoint-b', id: selected.id }
      }
    }
    if (selected && !isSegmentEntity(selected)) {
      const hx = selected.center.x + selected.radius
      if (Math.hypot(p.x - hx, p.y - selected.center.y) <= handleR) {
        return { type: 'disc-radius', id: selected.id }
      }
    }
    if (selection.type === 'exit') {
      if (Math.hypot(p.x - level.table.exit.center.x, p.y - level.table.exit.center.y) <= Math.max(handleR, 10)) {
        return { type: 'exit' }
      }
    }
    if (selection.type === 'portal') {
      const found = findPortalDoor(level, selection.id)
      if (found) {
        const { door, pair } = found
        const ep = doorEndpoints(door)
        if (Math.hypot(p.x - ep.b.x, p.y - ep.b.y) <= handleR) {
          return { type: 'portal-endpoint', id: door.id, pairId: pair.id, which: 'plus' }
        }
        if (Math.hypot(p.x - ep.a.x, p.y - ep.a.y) <= handleR) {
          return { type: 'portal-endpoint', id: door.id, pairId: pair.id, which: 'minus' }
        }
        if (Math.hypot(p.x - door.center.x, p.y - door.center.y) <= Math.max(handleR, 8)) {
          return { type: 'portal-center', id: door.id, pairId: pair.id }
        }
      }
    }
  }

  for (let i = level.table.obstacles.length - 1; i >= 0; i -= 1) {
    const obstacle = level.table.obstacles[i]
    if (isSegmentEntity(obstacle)) {
      const d = segmentDistance(p, obstacle.a, obstacle.b)
      if (d <= Math.max(8, handleR)) return { type: 'segment-body', id: obstacle.id }
    } else {
      const d = Math.hypot(p.x - obstacle.center.x, p.y - obstacle.center.y)
      if (d <= obstacle.radius + Math.max(4, handleR / 2)) return { type: 'disc-center', id: obstacle.id }
    }
  }

  // Portal doors are drawn above the furniture and are clickable as bodies.
  const portalPairs = level.table.portals ?? []
  for (let i = portalPairs.length - 1; i >= 0; i -= 1) {
    const pair = portalPairs[i]
    for (let j = pair.doors.length - 1; j >= 0; j -= 1) {
      const door = pair.doors[j]
      const ep = doorEndpoints(door)
      const d = segmentDistance(p, ep.a, ep.b)
      if (d <= Math.max(8, handleR)) {
        return { type: 'portal-body', id: door.id, pairId: pair.id }
      }
    }
  }

  if (Math.hypot(p.x - level.table.exit.center.x, p.y - level.table.exit.center.y) <= level.table.exit.radius) {
    return { type: 'exit' }
  }
  return { type: 'none' }
}

export function segmentDistance(p: Vec2, a: Vec2, b: Vec2): number {
  const abx = b.x - a.x
  const aby = b.y - a.y
  const len2 = abx * abx + aby * aby
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y)
  let t = ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t))
}

export function uniqueLevelName(levels: Level[], base: string): string {
  let name = base
  let n = 2
  while (levels.some((l) => l.name === name)) {
    name = `${base} ${n}`
    n += 1
  }
  return name
}

// ---------------------------------------------------------------------------
// Portal pairs
// ---------------------------------------------------------------------------

export function findPortalPair(level: Level, pairId: string): PortalPair | undefined {
  return (level.table.portals ?? []).find((p) => p.id === pairId)
}

export function findPortalDoor(
  level: Level,
  doorId: string | undefined,
): { pair: PortalPair; door: PortalDoor } | undefined {
  if (!doorId) return undefined
  for (const pair of level.table.portals ?? []) {
    const door = pair.doors.find((d) => d.id === doorId)
    if (door) return { pair, door }
  }
  return undefined
}

export interface PortalPatch {
  center?: Vec2
  angleDeg?: number
  u?: Vec2
  n?: Vec2
  a?: number
}

/**
 * Creates a portal pair from a dragged segment (door A). Door B is placed at
 * the first candidate offset that passes overlap validation; if every
 * candidate is invalid the operation returns the errors and no level change.
 */
export function addPortalPairFromSegment(
  level: Level,
  seg: { a: Vec2; b: Vec2 },
): { level: Level; pairId: string; doorAId: string; doorBId: string; errors: string[] } {
  const pairId = uid()
  const doorAId = uid()
  const doorBId = uid()
  const mid = { x: (seg.a.x + seg.b.x) / 2, y: (seg.a.y + seg.b.y) / 2 }
  const count = (level.table.portals ?? []).length
  const candidates: Vec2[] = [
    clampPointToTable({ x: mid.x + 300, y: mid.y }, level.table),
    clampPointToTable({ x: mid.x - 300, y: mid.y }, level.table),
    clampPointToTable({ x: mid.x, y: mid.y + 260 }, level.table),
    clampPointToTable({ x: mid.x, y: mid.y - 260 }, level.table),
    clampPointToTable({ x: Math.min(level.table.width - 120, mid.x + 220), y: mid.y + 220 }, level.table),
    clampPointToTable({ x: Math.max(120, mid.x - 220), y: mid.y - 220 }, level.table),
  ]
  let errors: string[] = []
  for (const centerB of candidates) {
    const candidate = createPortalPair({
      id: pairId,
      name: `传送门 ${count + 1}`,
      doorAId,
      doorBId,
      aSegment: seg,
      centerB,
    })
    const trialTable: Table = { ...level.table, portals: [...(level.table.portals ?? []), candidate] }
    errors = validateTablePortals(trialTable)
    if (errors.length === 0) {
      return {
        level: { ...level, table: trialTable },
        pairId,
        doorAId,
        doorBId,
        errors: [],
      }
    }
  }
  return { level, pairId, doorAId, doorBId, errors }
}

/** Updates one door; a half-width edit is propagated to the whole pair. */
export function updatePortalDoor(level: Level, doorId: string, patch: PortalPatch): Level {
  const portals = (level.table.portals ?? []).map((pair) => {
    if (!pair.doors.some((d) => d.id === doorId)) return pair
    if (patch.a !== undefined) {
      const a = Math.max(4, Math.min(800, Math.round(patch.a * 10) / 10))
      return { ...pair, doors: pair.doors.map((d) => ({ ...d, a })) as [PortalDoor, PortalDoor] }
    }
    const doors = pair.doors.map((d) => {
      if (d.id !== doorId) return d
      let next: PortalDoor = { ...d }
      if (patch.center) next = { ...next, center: { ...patch.center } }
      if (patch.angleDeg !== undefined) {
        const frame = frameFromAngle(patch.angleDeg)
        next = { ...next, u: frame.u, n: frame.n }
      } else if (patch.u && patch.n) {
        next = { ...next, u: normalize(patch.u), n: normalize(patch.n) }
      }
      return next
    }) as [PortalDoor, PortalDoor]
    return { ...pair, doors }
  })
  return { ...level, table: { ...level.table, portals } }
}

/** Moves one door by a delta, keeping its whole segment inside the table. */
export function movePortalDoorBy(level: Level, doorId: string, dx: number, dy: number): Level {
  const portals = (level.table.portals ?? []).map((pair) => {
    if (!pair.doors.some((d) => d.id === doorId)) return pair
    const doors = pair.doors.map((d) => {
      if (d.id !== doorId) return d
      const cx = d.center.x + dx
      const cy = d.center.y + dy
      const ex = d.a * Math.abs(d.u.x)
      const ey = d.a * Math.abs(d.u.y)
      const clampAxis = (v: number, extent: number, max: number) => {
        const lo = extent
        const hi = max - extent
        if (lo > hi) return Math.min(max, Math.max(0, v))
        return Math.min(hi, Math.max(lo, v))
      }
      return {
        ...d,
        center: { x: clampAxis(cx, ex, level.table.width), y: clampAxis(cy, ey, level.table.height) },
      }
    }) as [PortalDoor, PortalDoor]
    return { ...pair, doors }
  })
  return { ...level, table: { ...level.table, portals } }
}

/**
 * Drags a symmetric endpoint handle: the center stays fixed and the door
 * frame/half-width are re-derived from the pointer (plus endpoint uses
 * p−C; minus uses C−p so the u direction always points to the plus end).
 */
export function resizePortalDoorEndpoint(
  level: Level,
  doorId: string,
  p: Vec2,
  which: 'plus' | 'minus',
): Level {
  const found = findPortalDoor(level, doorId)
  if (!found) return level
  const d = found.door
  const v = which === 'plus' ? { x: p.x - d.center.x, y: p.y - d.center.y } : { x: d.center.x - p.x, y: d.center.y - p.y }
  const dist = Math.hypot(v.x, v.y)
  if (dist < 4) return level
  const angleDeg = (Math.atan2(v.y, v.x) * 180) / Math.PI
  const a = Math.max(4, Math.min(800, Math.round(dist * 10) / 10))
  return updatePortalDoor(level, doorId, { angleDeg, a })
}

/** Flips a door's directed frame (u,n both negated): reverses the trigger side. */
export function flipPortalDoorDirection(level: Level, doorId: string): Level {
  const portals = (level.table.portals ?? []).map((pair) => {
    if (!pair.doors.some((d) => d.id === doorId)) return pair
    const doors = pair.doors.map((d) =>
      d.id === doorId ? { ...d, u: { x: -d.u.x, y: -d.u.y }, n: { x: -d.n.x, y: -d.n.y } } : d,
    ) as [PortalDoor, PortalDoor]
    return { ...pair, doors }
  })
  return { ...level, table: { ...level.table, portals } }
}

export function removePortalPair(level: Level, pairId: string): Level {
  return {
    ...level,
    table: { ...level.table, portals: (level.table.portals ?? []).filter((p) => p.id !== pairId) },
  }
}

export function renamePortalPair(level: Level, pairId: string, name: string): Level {
  return {
    ...level,
    table: {
      ...level.table,
      portals: (level.table.portals ?? []).map((p) => (p.id === pairId ? { ...p, name } : p)),
    },
  }
}

/** Edit-time validation for the active table's portal configuration. */
export function portalValidationErrors(level: Level): string[] {
  return validateTablePortals(level.table)
}
