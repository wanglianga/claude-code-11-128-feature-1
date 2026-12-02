import type { Level, Table, EmitterSettings, Obstacle } from '../physics/types'
import { cloneTable, cloneEmitter } from '../physics/types'

/**
 * Seed levels.
 *
 * Coordinates: x right, y down (canvas convention); physics time in seconds;
 * speed in desk-units per second; the marble is a radius-less point; the exit
 * is the absorbing disc. Both required levels use integer geometry and
 * non-degenerate launch angles, so restart/restore reproduces the exact same
 * bounce order.
 */

/** 1) Direct shot: a clear corridor from the left edge to the exit. */
const directTable: Table = {
  width: 960,
  height: 600,
  exit: { center: { x: 820, y: 300 }, radius: 34 },
  obstacles: [
    { id: 'd-shield-top', kind: 'segment', name: '上方挡板', a: { x: 300, y: 140 }, b: { x: 620, y: 140 } },
    { id: 'd-shield-bottom', kind: 'segment', name: '下方挡板', a: { x: 300, y: 460 }, b: { x: 620, y: 460 } },
    { id: 'd-marker', kind: 'disc', name: '装饰圆盘', center: { x: 660, y: 210 }, radius: 26 },
  ],
}

const directEmitter: EmitterSettings = {
  x: 90,
  y: 300,
  angleDeg: 0,
  speed: 600,
}

/**
 * 2) Bank shot. The launch from the left goes down-right at 45°, hits the
 * floor at (570,600), reflects to up-right at 45°, and reaches the exit at
 * (780,390). A vertical shield at x=500 blocks any straight line to the
 * exit, so the player genuinely must bounce.
 */
const bankTable: Table = {
  width: 960,
  height: 600,
  exit: { center: { x: 780, y: 390 }, radius: 30 },
  obstacles: [
    { id: 'b-shield', kind: 'segment', name: '出口护盾', a: { x: 500, y: 0 }, b: { x: 500, y: 300 } },
    { id: 'b-guide', kind: 'disc', name: '装饰圆盘', center: { x: 300, y: 430 }, radius: 22 },
  ],
}

const bankEmitter: EmitterSettings = {
  x: 90,
  y: 120,
  angleDeg: 45,
  speed: 700,
}

/** Distance from point to a path segment, used to keep dense decorations off the route. */
function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const abx = bx - ax
  const aby = by - ay
  const len2 = abx * abx + aby * aby
  let t = len2 === 0 ? 0 : ((px - ax) * abx + (py - ay) * aby) / len2
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t))
}

/** 3) Dense table: the bank route plus many discs that are off the route. */
function denseTable(): Table {
  const base = cloneTable(bankTable)
  const paths: Array<[number, number, number, number]> = [
    [90, 120, 570, 600],
    [570, 600, 780, 390],
    [500, 0, 500, 300],
  ]
  const extra: Obstacle[] = []
  for (let i = 0; i < 7; i += 1) {
    for (let j = 0; j < 5; j += 1) {
      const x = 140 + i * 110
      const y = 80 + j * 100
      const r = 14
      if (Math.hypot(x - 780, y - 390) < r + 40) continue
      if (Math.hypot(x - 90, y - 120) < r + 30) continue
      if (paths.some(([ax, ay, bx, by]) => segDist(x, y, ax, ay, bx, by) < r + 36)) continue
      extra.push({ id: `den-${i}-${j}`, kind: 'disc', name: '密集圆盘', center: { x, y }, radius: r })
    }
  }
  base.obstacles.push(...extra)
  return base
}

export const DIRECT_LEVEL_ID = 'level-direct'
export const BANK_LEVEL_ID = 'level-bank'
export const DENSE_LEVEL_ID = 'level-dense'
export const EMPTY_LEVEL_ID = 'level-empty'
export const PORTAL_LOOP_LEVEL_ID = 'level-portal-loop'

/**
 * 4) Portal loop. A directed pair uses the task's canonical frames:
 *    door A u=(1,0), n=(0,1) (horizontal gate, trigger from below upward);
 *    door B u=(0,1), n=(-1,0) (vertical gate, exit leaves to the left).
 *    The canonical map turns v=(0,-700) at A into (-700,0) at B. Three 45°
 *    plates form a closed return chain (left → down → left → up back to A);
 *    a decorative disc sits off the route. The run is bounded by the
 *    per-shot portal budget and stops with an explicit budget verdict.
 */
const portalLoopTable: Table = {
  width: 960,
  height: 600,
  exit: { center: { x: 906, y: 92 }, radius: 20 },
  obstacles: [
    // R1: left-moving flight from B hits (600,300), 135° plate -> down.
    { id: 'pl-r1', kind: 'segment', name: '循环斜板一', a: { x: 650.9, y: 249.1 }, b: { x: 549.1, y: 350.9 } },
    // R2: downward flight hits (600,480), 135° plate -> left.
    { id: 'pl-r2', kind: 'segment', name: '循环斜板二', a: { x: 650.9, y: 429.1 }, b: { x: 549.1, y: 530.9 } },
    // R3: leftward flight hits (190,480), a 47° plate routes it back to A
    // with a small offset (the slight asymmetry keeps the loop non-repeating,
    // so the per-run portal budget is the binding stop for the seed).
    { id: 'pl-r3', kind: 'segment', name: '循环斜板三', a: { x: 140.9, y: 427.3 }, b: { x: 239.1, y: 532.7 } },
    { id: 'pl-d1', kind: 'disc', name: '循环挡盘', center: { x: 880, y: 480 }, radius: 24 },
  ],
  portals: [
    {
      id: 'pl-pair',
      name: '循环门对',
      doors: [
        { id: 'pl-door-a', pairId: 'pl-pair', slot: 0, name: '入口门 A', center: { x: 190, y: 300 }, u: { x: 1, y: 0 }, n: { x: 0, y: 1 }, a: 55 },
        { id: 'pl-door-b', pairId: 'pl-pair', slot: 1, name: '出口门 B', center: { x: 770, y: 300 }, u: { x: 0, y: 1 }, n: { x: -1, y: 0 }, a: 55 },
      ],
    },
  ],
}

const portalLoopEmitter: EmitterSettings = {
  x: 190,
  y: 400,
  angleDeg: 270,
  speed: 700,
}

export function createSeedLevels(): Level[] {
  return [
    {
      id: DIRECT_LEVEL_ID,
      name: '直接到达',
      version: 1,
      tag: 'direct',
      description:
        '一条从左侧发射点直达出口的走廊。直接试射、观察接触日志即可完成；用于验证匀速直线运动与出口吸收。',
      table: cloneTable(directTable),
      emitter: cloneEmitter(directEmitter),
    },
    {
      id: BANK_LEVEL_ID,
      name: '反弹到达',
      version: 1,
      tag: 'bank',
      description:
        '出口被竖直护盾遮住，直线无法到达。默认以 45° 向右下发射，弹珠先撞上桌面底部 (570,600)，镜面反射后沿右上 45° 方向进入出口。',
      table: cloneTable(bankTable),
      emitter: cloneEmitter(bankEmitter),
    },
    {
      id: DENSE_LEVEL_ID,
      name: '密集圆盘',
      version: 1,
      tag: 'dense',
      description:
        '在反弹关卡上叠加大批不挡路的圆盘。同一发球分别用“逐个扫描”和“空间哈希”运行，对比精确求交次数。',
      table: denseTable(),
      emitter: cloneEmitter(bankEmitter),
    },
    {
      id: PORTAL_LOOP_LEVEL_ID,
      name: '传送门循环',
      version: 1,
      tag: 'portal',
      description:
        '成对有向传送门：从门 A 正法向侧（下方）向上横穿开区间后，按 v′=(v·uA)uB−(v·nA)nB 从门 B 正面飞出，偏移 s 保持。循环途中有斜板与挡盘；达到单次穿门预算会报告“预算停止”，重复门状态则暂停。',
      table: cloneTable(portalLoopTable),
      emitter: cloneEmitter(portalLoopEmitter),
    },
  ]
}

/** Starter template for "add level": a small bank-style layout without the seed's name. */
export function uniqueLevelTemplate(_levels: Level[]): Level {
  const base = cloneTable(bankTable)
  return {
    id: 'level-template',
    name: '新关卡',
    version: 1,
    tag: 'bank',
    description: '从反弹模板开始：编辑机关后重新试射。',
    table: base,
    emitter: cloneEmitter(bankEmitter),
  }
}

/** A blank level for free editing. */
export function createEmptyLevel(): Level {
  return {
    id: EMPTY_LEVEL_ID,
    name: '空白关卡',
    version: 1,
    tag: 'direct',
    description: '空白桌面：拖动弧线或圆盘布置机关，再设置发射点试射。',
    table: {
      width: 960,
      height: 600,
      exit: { center: { x: 780, y: 300 }, radius: 34 },
      obstacles: [],
    },
    emitter: { x: 100, y: 300, angleDeg: 0, speed: 600 },
  }
}

export interface LevelSolution {
  levelId: string
  position: { x: number; y: number }
  angleDeg: number
  speed: number
  expectedBounces: number
  expectedExit: boolean
}

/** Reference launches verified in unit tests. */
export const REFERENCE_SOLUTIONS: LevelSolution[] = [
  {
    levelId: DIRECT_LEVEL_ID,
    position: { x: 90, y: 300 },
    angleDeg: 0,
    speed: 600,
    expectedBounces: 0,
    expectedExit: true,
  },
  {
    levelId: BANK_LEVEL_ID,
    position: { x: 90, y: 120 },
    angleDeg: 45,
    speed: 700,
    expectedBounces: 1,
    expectedExit: true,
  },
]
