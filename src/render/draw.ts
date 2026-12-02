import type { ContactRecord, EmitterSettings, PortalDoor, Table, UndeterminedInfo } from '../physics/types'
import type { Vec2 } from '../physics/geometry'
import { isSegmentEntity } from '../physics/types'
import type { TraceLeg } from '../physics/trace'
import { doorEndpoints } from '../physics/portals'

export interface Selection {
  type: 'segment' | 'disc' | 'exit' | 'emitter' | 'portal' | 'none'
  id?: string
}

export interface ViewModel {
  table: Table
  emitter: EmitterSettings
  editMode: boolean
  /** Present once a shot exists. Always rendered from the frozen snapshot. */
  shot: {
    pos: Vec2
    vel: Vec2
    status: string
    contacts: ContactRecord[]
    undetermined: UndeterminedInfo | null
    stalePreview: boolean
  } | null
  /** Ordered flight polylines and portal jump links built from the log. */
  traceLegs: TraceLeg[]
  selection: Selection
  hoverId: string | null
  showGrid: boolean
  /** Editing handles are drawn only in edit mode. */
  showHandles: boolean
}

const COLORS = {
  backdrop: '#0a0f1e',
  table: '#0f1626',
  tableEdge: '#2b3a5c',
  grid: 'rgba(110,150,220,0.085)',
  wall: '#54648a',
  wallGlow: 'rgba(84,100,138,0.35)',
  segment: '#f0b355',
  segmentGlow: 'rgba(240,179,85,0.18)',
  disc: '#ee7c68',
  discGlow: 'rgba(238,124,104,0.18)',
  exit: '#a78bfa',
  exitGlow: 'rgba(167,139,250,0.20)',
  emitter: '#5eead4',
  trace: '#7dd3fc',
  traceOld: 'rgba(125,211,252,0.35)',
  portal: '#e879f9',
  portalSoft: 'rgba(232,121,249,0.55)',
  portalJump: 'rgba(240,171,252,0.9)',
  portalPalette: ['#e879f9', '#22d3ee', '#a3e635', '#fb923c'],
  marble: '#f8fafc',
  marbleGlow: 'rgba(248,250,252,0.35)',
  selection: '#f8fafc',
  hover: 'rgba(248,250,252,0.55)',
  contact: '#e2e8f0',
  tangent: '#facc15',
  undetermined: '#fb7185',
  budget: '#fbbf24',
}

export function portalPairColor(table: Table, pairId: string): string {
  const idx = (table.portals ?? []).findIndex((p) => p.id === pairId)
  return COLORS.portalPalette[((idx % COLORS.portalPalette.length) + COLORS.portalPalette.length) % COLORS.portalPalette.length]
}

/**
 * Canvas font stacks. The bundled @fontsource variable CJK family is named
 * "Noto Sans SC Variable"; listing it first lets canvas render Chinese door
 * labels even on systems without a CJK system font (headless containers).
 */
const SANS_FONT = '"Noto Sans SC Variable", "Noto Sans SC", ui-sans-serif, system-ui, sans-serif'
const MONO_FONT =
  'ui-monospace, SFMono-Regular, Menlo, Consolas, "Noto Sans SC Variable", "Noto Sans SC", monospace'

export interface CanvasLayout {
  width: number
  height: number
  dpr: number
  scale: number
  offsetX: number
  offsetY: number
}

export function computeLayout(cssWidth: number, cssHeight: number, table: Table, dpr: number): CanvasLayout {
  const scale = Math.min(cssWidth / table.width, cssHeight / table.height)
  return {
    width: cssWidth,
    height: cssHeight,
    dpr,
    scale,
    offsetX: (cssWidth - table.width * scale) / 2,
    offsetY: (cssHeight - table.height * scale) / 2,
  }
}

export function deskToScreen(p: Vec2, layout: CanvasLayout): Vec2 {
  return { x: layout.offsetX + p.x * layout.scale, y: layout.offsetY + p.y * layout.scale }
}

export function screenToDesk(x: number, y: number, layout: CanvasLayout): Vec2 {
  return { x: (x - layout.offsetX) / layout.scale, y: (y - layout.offsetY) / layout.scale }
}

export function drawScene(
  ctx: CanvasRenderingContext2D,
  layout: CanvasLayout,
  view: ViewModel,
): void {
  const { width, height, dpr, scale, offsetX, offsetY } = layout
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, width * dpr, height * dpr)
  ctx.fillStyle = COLORS.backdrop
  ctx.fillRect(0, 0, width * dpr, height * dpr)
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * offsetX, dpr * offsetY)

  const table = view.table

  // Table surface.
  ctx.fillStyle = COLORS.table
  ctx.fillRect(0, 0, table.width, table.height)
  if (view.showGrid) drawGrid(ctx, table)
  drawTableEdge(ctx, table)

  // Trajectory behind the furniture (flights + portal jump links).
  drawTraceLegs(ctx, view.traceLegs)

  // Boundary walls + obstacles + exit.
  drawWalls(ctx, table)
  for (const obstacle of table.obstacles) {
    const selected = view.selection.type === obstacle.kind && view.selection.id === obstacle.id
    const hovered = view.hoverId === obstacle.id
    if (isSegmentEntity(obstacle)) drawSegment(ctx, obstacle, selected, hovered, view.showHandles)
    else drawDisc(ctx, obstacle, selected, hovered, view.showHandles)
  }
  drawExit(ctx, view, table)

  // Directed portal pairs (above furniture so gates stay clickable/visible).
  drawPortalLinks(ctx, table)
  drawPortals(ctx, view)

  // Emitter.
  drawEmitter(ctx, view.emitter, view.selection.type === 'emitter', view.showHandles, view.editMode)

  // Marble + contact markers.
  if (view.shot) {
    drawContacts(ctx, view.shot.contacts)
    drawMarble(ctx, view.shot.pos, view.shot.vel, view.shot.status)
    if (view.shot.undetermined) drawUndetermined(ctx, view.shot.undetermined, view.shot.pos)
  }

  // Edit-mode launch preview.
  if (view.editMode && view.showHandles) drawLaunchPreview(ctx, view.emitter)
}

function drawGrid(ctx: CanvasRenderingContext2D, table: Table): void {
  const step = 60
  ctx.save()
  ctx.strokeStyle = COLORS.grid
  ctx.lineWidth = 1
  ctx.beginPath()
  for (let x = step; x < table.width; x += step) {
    ctx.moveTo(x, 0)
    ctx.lineTo(x, table.height)
  }
  for (let y = step; y < table.height; y += step) {
    ctx.moveTo(0, y)
    ctx.lineTo(table.width, y)
  }
  ctx.stroke()
  ctx.restore()
}

function drawTableEdge(ctx: CanvasRenderingContext2D, table: Table): void {
  ctx.save()
  ctx.strokeStyle = COLORS.tableEdge
  ctx.lineWidth = 2
  ctx.strokeRect(1, 1, table.width - 2, table.height - 2)
  ctx.restore()
}

function drawWalls(ctx: CanvasRenderingContext2D, table: Table): void {
  ctx.save()
  ctx.strokeStyle = COLORS.wall
  ctx.lineWidth = 6
  ctx.shadowColor = COLORS.wallGlow
  ctx.shadowBlur = 8
  ctx.beginPath()
  ctx.moveTo(3, 3)
  ctx.lineTo(table.width - 3, 3)
  ctx.lineTo(table.width - 3, table.height - 3)
  ctx.lineTo(3, table.height - 3)
  ctx.closePath()
  ctx.stroke()
  ctx.restore()
}

function drawSegment(
  ctx: CanvasRenderingContext2D,
  seg: { id: string; a: Vec2; b: Vec2; name?: string },
  selected: boolean,
  hovered: boolean,
  handles: boolean,
): void {
  ctx.save()
  ctx.strokeStyle = selected ? COLORS.selection : hovered ? '#ffd88a' : COLORS.segment
  ctx.lineWidth = selected ? 7 : 5
  ctx.shadowColor = COLORS.segmentGlow
  ctx.shadowBlur = selected ? 14 : 6
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(seg.a.x, seg.a.y)
  ctx.lineTo(seg.b.x, seg.b.y)
  ctx.stroke()
  ctx.shadowBlur = 0
  if (handles) {
    drawHandle(ctx, seg.a, selected ? COLORS.selection : '#f5d79a')
    drawHandle(ctx, seg.b, selected ? COLORS.selection : '#f5d79a')
  }
  ctx.restore()
}

function drawDisc(
  ctx: CanvasRenderingContext2D,
  disc: { id: string; center: Vec2; radius: number },
  selected: boolean,
  hovered: boolean,
  handles: boolean,
): void {
  ctx.save()
  ctx.fillStyle = selected ? 'rgba(248,250,252,0.18)' : hovered ? 'rgba(255,216,138,0.22)' : COLORS.discGlow
  ctx.beginPath()
  ctx.arc(disc.center.x, disc.center.y, disc.radius, 0, Math.PI * 2)
  ctx.fill()
  ctx.lineWidth = selected ? 6 : 4
  ctx.strokeStyle = selected ? COLORS.selection : hovered ? '#ffd88a' : COLORS.disc
  ctx.shadowColor = COLORS.discGlow
  ctx.shadowBlur = selected ? 14 : 6
  ctx.stroke()
  ctx.shadowBlur = 0
  // center cross
  ctx.strokeStyle = 'rgba(255,255,255,0.35)'
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(disc.center.x - 5, disc.center.y)
  ctx.lineTo(disc.center.x + 5, disc.center.y)
  ctx.moveTo(disc.center.x, disc.center.y - 5)
  ctx.lineTo(disc.center.x, disc.center.y + 5)
  ctx.stroke()
  if (handles) {
    drawHandle(ctx, disc.center, selected ? COLORS.selection : '#f7a58f')
    if (selected) {
      // Radius handle (drag outward).
      const hx = disc.center.x + disc.radius
      const hy = disc.center.y
      drawHandle(ctx, { x: hx, y: hy }, '#f7a58f', 5)
      ctx.strokeStyle = 'rgba(247,165,143,0.5)'
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(disc.center.x, disc.center.y)
      ctx.lineTo(hx, hy)
      ctx.stroke()
    }
  }
  ctx.restore()
}

function drawExit(ctx: CanvasRenderingContext2D, view: ViewModel, table: Table): void {
  const { center, radius } = table.exit
  const selected = view.selection.type === 'exit'
  const won = view.shot?.status === 'won'
  ctx.save()
  const grad = ctx.createRadialGradient(center.x, center.y, radius * 0.1, center.x, center.y, radius)
  grad.addColorStop(0, won ? 'rgba(196,181,253,0.55)' : 'rgba(167,139,250,0.28)')
  grad.addColorStop(1, 'rgba(167,139,250,0.04)')
  ctx.fillStyle = grad
  ctx.beginPath()
  ctx.arc(center.x, center.y, radius, 0, Math.PI * 2)
  ctx.fill()
  ctx.strokeStyle = selected ? COLORS.selection : COLORS.exit
  ctx.lineWidth = selected ? 5 : 3
  ctx.shadowColor = COLORS.exitGlow
  ctx.shadowBlur = 14
  ctx.beginPath()
  ctx.arc(center.x, center.y, radius, 0, Math.PI * 2)
  ctx.stroke()
  ctx.shadowBlur = 0
  // concentric rings
  ctx.strokeStyle = 'rgba(167,139,250,0.45)'
  ctx.lineWidth = 1
  for (const k of [0.72, 0.45]) {
    ctx.beginPath()
    ctx.arc(center.x, center.y, radius * k, 0, Math.PI * 2)
    ctx.stroke()
  }
  ctx.fillStyle = 'rgba(226,216,255,0.9)'
  ctx.font = `600 12px ${SANS_FONT}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('EXIT', center.x, center.y)
  if (view.showHandles && selected) drawHandle(ctx, center, COLORS.selection)
  ctx.restore()
}

function drawEmitter(
  ctx: CanvasRenderingContext2D,
  emitter: EmitterSettings,
  selected: boolean,
  handles: boolean,
  editMode: boolean,
): void {
  const rad = (emitter.angleDeg * Math.PI) / 180
  const p = { x: emitter.x, y: emitter.y }
  const dir = { x: Math.cos(rad), y: Math.sin(rad) }
  const tip = { x: p.x + dir.x * 46, y: p.y + dir.y * 46 }
  ctx.save()
  // speed halo: barrel length encodes speed
  const barrel = Math.min(150, 40 + emitter.speed / 12)
  const end = { x: p.x + dir.x * barrel, y: p.y + dir.y * barrel }
  ctx.strokeStyle = selected ? COLORS.selection : 'rgba(94,234,212,0.55)'
  ctx.lineWidth = selected ? 4 : 3
  ctx.setLineDash([6, 6])
  ctx.beginPath()
  ctx.moveTo(p.x, p.y)
  ctx.lineTo(end.x, end.y)
  ctx.stroke()
  ctx.setLineDash([])

  ctx.fillStyle = COLORS.emitter
  ctx.shadowColor = 'rgba(94,234,212,0.5)'
  ctx.shadowBlur = 12
  ctx.beginPath()
  ctx.arc(p.x, p.y, 9, 0, Math.PI * 2)
  ctx.fill()
  ctx.beginPath()
  ctx.moveTo(tip.x + dir.x * 8, tip.y + dir.y * 8)
  ctx.lineTo(p.x + dir.x * 8 + -dir.y * 6, p.y + dir.y * 8 + dir.x * 6)
  ctx.lineTo(p.x + dir.x * 8 + dir.y * 6, p.y + dir.y * 8 - dir.x * 6)
  ctx.closePath()
  ctx.fill()
  ctx.shadowBlur = 0
  if (handles) {
    drawHandle(ctx, p, selected ? COLORS.selection : COLORS.emitter)
    if (editMode) {
      drawHandle(ctx, { x: p.x + dir.x * 90, y: p.y + dir.y * 90 }, '#a7f3d0', 5)
      ctx.fillStyle = 'rgba(94,234,212,0.9)'
      ctx.font = `500 11px ${MONO_FONT}`
      ctx.textAlign = 'left'
      ctx.fillText(`${emitter.angleDeg.toFixed(0)}° · v=${emitter.speed}`, p.x + 14, p.y - 14)
    }
  }
  ctx.restore()
}

function drawHandle(
  ctx: CanvasRenderingContext2D,
  p: Vec2,
  color: string,
  radius = 7,
): void {
  ctx.save()
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.arc(p.x, p.y, radius, 0, Math.PI * 2)
  ctx.fill()
  ctx.strokeStyle = 'rgba(10,15,30,0.8)'
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.arc(p.x, p.y, radius, 0, Math.PI * 2)
  ctx.stroke()
  ctx.restore()
}

// ----- portals -------------------------------------------------------------

/** Faint curved linkage between the two doors of each pair (pair identity). */
function drawPortalLinks(ctx: CanvasRenderingContext2D, table: Table): void {
  const pairs = table.portals ?? []
  ctx.save()
  pairs.forEach((pair, idx) => {
    const color = COLORS.portalPalette[idx % COLORS.portalPalette.length]
    const [d0, d1] = pair.doors
    const mid = { x: (d0.center.x + d1.center.x) / 2, y: (d0.center.y + d1.center.y) / 2 }
    const dx = d1.center.x - d0.center.x
    const dy = d1.center.y - d0.center.y
    const len = Math.hypot(dx, dy) || 1
    // Perpendicular bow, alternating side per pair.
    const bow = (idx % 2 === 0 ? 1 : -1) * Math.min(60, len * 0.18)
    const ctrl = { x: mid.x + (-dy / len) * bow, y: mid.y + (dx / len) * bow }
    ctx.strokeStyle = color
    ctx.globalAlpha = 0.22
    ctx.lineWidth = 1.5
    ctx.setLineDash([3, 9])
    ctx.beginPath()
    ctx.moveTo(d0.center.x, d0.center.y)
    ctx.quadraticCurveTo(ctrl.x, ctrl.y, d1.center.x, d1.center.y)
    ctx.stroke()
    ctx.setLineDash([])
    ctx.globalAlpha = 0.85
    ctx.fillStyle = color
    ctx.font = `600 11px ${SANS_FONT}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const label = pair.name || `门对 ${idx + 1}`
    ctx.fillText(label, ctrl.x, ctrl.y)
  })
  ctx.restore()
}

function drawPortals(ctx: CanvasRenderingContext2D, view: ViewModel): void {
  const table = view.table
  const pairs = table.portals ?? []
  pairs.forEach((pair) => {
    const color = portalPairColor(table, pair.id)
    for (const door of pair.doors) {
      const selected = view.selection.type === 'portal' && view.selection.id === door.id
      const hovered = view.hoverId === door.id
      drawPortalDoor(ctx, door, color, selected, hovered, view.showHandles)
    }
  })
}

function drawPortalDoor(
  ctx: CanvasRenderingContext2D,
  door: PortalDoor,
  color: string,
  selected: boolean,
  hovered: boolean,
  handles: boolean,
): void {
  const ep = doorEndpoints(door)
  ctx.save()
  // Positive-normal side tint (the side from which a legal crossing starts).
  const nTip = { x: door.center.x + door.n.x * 30, y: door.center.y + door.n.y * 30 }
  ctx.strokeStyle = color
  ctx.globalAlpha = selected ? 0.5 : hovered ? 0.4 : 0.28
  ctx.lineWidth = 1.5
  ctx.setLineDash([4, 5])
  ctx.beginPath()
  ctx.moveTo(door.center.x, door.center.y)
  ctx.lineTo(nTip.x, nTip.y)
  ctx.stroke()
  ctx.setLineDash([])
  ctx.globalAlpha = 1

  // The directed gate segment itself.
  ctx.strokeStyle = selected ? COLORS.selection : hovered ? '#f5d0fe' : color
  ctx.lineWidth = selected ? 7 : 5
  ctx.shadowColor = color
  ctx.shadowBlur = selected ? 16 : 8
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(ep.a.x, ep.a.y)
  ctx.lineTo(ep.b.x, ep.b.y)
  ctx.stroke()
  ctx.shadowBlur = 0

  // Endpoint caps.
  for (const p of [ep.a, ep.b]) {
    ctx.fillStyle = selected ? COLORS.selection : color
    ctx.beginPath()
    ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = 'rgba(10,15,30,0.85)'
    ctx.lineWidth = 1.2
    ctx.stroke()
  }

  // Tangent direction chevron at the +u end (s increases along u).
  const arrowBase = { x: ep.b.x - door.u.x * 12, y: ep.b.y - door.u.y * 12 }
  const arrowTip = { x: ep.b.x + door.u.x * 12, y: ep.b.y + door.u.y * 12 }
  ctx.strokeStyle = 'rgba(10,15,30,0.9)'
  ctx.lineWidth = 2.5
  ctx.beginPath()
  ctx.moveTo(arrowBase.x, arrowBase.y)
  ctx.lineTo(arrowTip.x, arrowTip.y)
  ctx.stroke()
  drawArrowHead(ctx, arrowTip, door.u, 7, 'rgba(10,15,30,0.9)')

  // +n label at the normal arrow tip.
  ctx.fillStyle = color
  ctx.font = `700 10px ${MONO_FONT}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('+n', nTip.x + door.n.x * 10, nTip.y + door.n.y * 10)

  // Door label on the negative-normal side.
  const labelPos = { x: door.center.x - door.n.x * 16, y: door.center.y - door.n.y * 16 }
  ctx.font = `600 12px ${SANS_FONT}`
  ctx.fillStyle = selected ? '#ffffff' : color
  ctx.fillText(door.name ?? (door.slot === 0 ? '门 A' : '门 B'), labelPos.x, labelPos.y)

  if (handles && selected) {
    drawHandle(ctx, ep.a, COLORS.selection)
    drawHandle(ctx, ep.b, COLORS.selection)
    drawHandle(ctx, door.center, COLORS.selection, 6)
  }
  ctx.restore()
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  tip: Vec2,
  dir: Vec2,
  size: number,
  color: string,
): void {
  const l = Math.hypot(dir.x, dir.y) || 1
  const ux = dir.x / l
  const uy = dir.y / l
  const px = -uy
  const py = ux
  ctx.save()
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.moveTo(tip.x + ux * size * 0.4, tip.y + uy * size * 0.4)
  ctx.lineTo(tip.x - ux * size + px * size * 0.6, tip.y - uy * size + py * size * 0.6)
  ctx.lineTo(tip.x - ux * size - px * size * 0.6, tip.y - uy * size - py * size * 0.6)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}

// ----- trace ---------------------------------------------------------------

function drawTraceLegs(ctx: CanvasRenderingContext2D, legs: TraceLeg[]): void {
  if (legs.length === 0) return
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  for (const leg of legs) {
    if (leg.kind === 'flight') {
      const pts = leg.points
      for (let i = 0; i < pts.length - 1; i += 1) {
        const a = pts[i]
        const b = pts[i + 1]
        const t = (i + 1) / Math.max(1, pts.length - 1)
        ctx.strokeStyle = COLORS.trace
        ctx.globalAlpha = 0.28 + 0.5 * t
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.moveTo(a.x, a.y)
        ctx.lineTo(b.x, b.y)
        ctx.stroke()
      }
    } else {
      // Portal jump: a distinct dashed fuchsia link with an arrow at the exit.
      ctx.globalAlpha = 0.95
      ctx.strokeStyle = COLORS.portalJump
      ctx.lineWidth = 2.4
      ctx.shadowColor = COLORS.portalSoft
      ctx.shadowBlur = 8
      ctx.setLineDash([8, 7])
      ctx.beginPath()
      ctx.moveTo(leg.from.x, leg.from.y)
      ctx.lineTo(leg.to.x, leg.to.y)
      ctx.stroke()
      ctx.setLineDash([])
      ctx.shadowBlur = 0
      const d = { x: leg.to.x - leg.from.x, y: leg.to.y - leg.from.y }
      drawArrowHead(ctx, leg.to, d, 9, COLORS.portalJump)
    }
  }
  ctx.globalAlpha = 1
  ctx.restore()
}

function drawContacts(ctx: CanvasRenderingContext2D, contacts: ContactRecord[]): void {
  ctx.save()
  for (const c of contacts) {
    if (c.entityKind === 'portal' && c.portal) {
      drawPortalContact(ctx, c)
      continue
    }
    const isExit = c.success
    const isTangent = c.tangent
    const color = isExit ? COLORS.exit : isTangent ? COLORS.tangent : COLORS.contact
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.arc(c.point.x, c.point.y, isExit ? 6 : 4.5, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = 'rgba(10,15,30,0.85)'
    ctx.lineWidth = 1.2
    ctx.stroke()
    // Contact index
    ctx.fillStyle = 'rgba(226,232,240,0.75)'
    ctx.font = `500 10px ${MONO_FONT}`
    ctx.textAlign = 'left'
    ctx.textBaseline = 'bottom'
    ctx.fillText(`#${c.index}`, c.point.x + 7, c.point.y - 5)

    if (!isExit && !isTangent) {
      // Outgoing direction arrow.
      const len = 26
      const dir = normalizeVec(c.outgoing)
      ctx.strokeStyle = color
      ctx.globalAlpha = 0.8
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.moveTo(c.point.x, c.point.y)
      ctx.lineTo(c.point.x + dir.x * len, c.point.y + dir.y * len)
      ctx.stroke()
      ctx.globalAlpha = 1
    }
  }
  ctx.restore()
}

function drawPortalContact(ctx: CanvasRenderingContext2D, c: ContactRecord): void {
  const p = c.portal!
  const color = COLORS.portal
  // Entry marker (on the entry door).
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.arc(c.point.x, c.point.y, 5.5, 0, Math.PI * 2)
  ctx.fill()
  ctx.strokeStyle = 'rgba(10,15,30,0.9)'
  ctx.lineWidth = 1.4
  ctx.stroke()
  // Exit marker (on the paired door at the same s).
  ctx.strokeStyle = color
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.arc(p.exitPoint.x, p.exitPoint.y, 7, 0, Math.PI * 2)
  ctx.stroke()
  ctx.fillStyle = 'rgba(232,121,249,0.35)'
  ctx.beginPath()
  ctx.arc(p.exitPoint.x, p.exitPoint.y, 4, 0, Math.PI * 2)
  ctx.fill()
  // Serial + unified log index at the entry.
  ctx.fillStyle = 'rgba(250,232,255,0.95)'
  ctx.font = `700 10px ${MONO_FONT}`
  ctx.textAlign = 'left'
  ctx.textBaseline = 'bottom'
  ctx.fillText(`门${p.portalIndex + 1} #${c.index}`, c.point.x + 8, c.point.y - 6)
  // Outgoing direction arrow at the exit (the transformed velocity).
  const dir = normalizeVec(c.outgoing)
  const len = 28
  ctx.strokeStyle = COLORS.portalJump
  ctx.globalAlpha = 0.95
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(p.exitPoint.x, p.exitPoint.y)
  ctx.lineTo(p.exitPoint.x + dir.x * len, p.exitPoint.y + dir.y * len)
  ctx.stroke()
  ctx.globalAlpha = 1
}

function drawMarble(
  ctx: CanvasRenderingContext2D,
  pos: Vec2,
  vel: Vec2,
  status: string,
): void {
  ctx.save()
  const color =
    status === 'undetermined' || status === 'portal-cycle'
      ? COLORS.undetermined
      : status === 'portal-limit' || status === 'contact-limit'
        ? COLORS.budget
        : COLORS.marble
  ctx.shadowColor = status === 'won' ? 'rgba(167,139,250,0.8)' : COLORS.marbleGlow
  ctx.shadowBlur = 16
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.arc(pos.x, pos.y, 5.5, 0, Math.PI * 2)
  ctx.fill()
  ctx.shadowBlur = 0
  ctx.strokeStyle = 'rgba(125,211,252,0.6)'
  ctx.lineWidth = 1.5
  ctx.beginPath()
  const dir = normalizeVec(vel)
  ctx.moveTo(pos.x + dir.x * 10, pos.y + dir.y * 10)
  ctx.lineTo(pos.x + dir.x * 30, pos.y + dir.y * 30)
  ctx.stroke()
  ctx.restore()
}

function drawUndetermined(
  ctx: CanvasRenderingContext2D,
  info: UndeterminedInfo,
  marble: Vec2,
): void {
  ctx.save()
  for (const candidate of info.candidates) {
    if (!candidate.point) continue
    ctx.strokeStyle = COLORS.undetermined
    ctx.globalAlpha = 0.7
    ctx.setLineDash([4, 4])
    ctx.lineWidth = 1.2
    ctx.beginPath()
    ctx.moveTo(marble.x, marble.y)
    ctx.lineTo(candidate.point.x, candidate.point.y)
    ctx.stroke()
    ctx.setLineDash([])
    ctx.globalAlpha = 1
    ctx.strokeStyle = COLORS.undetermined
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.arc(candidate.point.x, candidate.point.y, 11, 0, Math.PI * 2)
    ctx.stroke()
    ctx.fillStyle = 'rgba(251,113,133,0.9)'
    ctx.font = `500 10px ${MONO_FONT}`
    ctx.textAlign = 'left'
    ctx.fillText(candidate.entityName, candidate.point.x + 14, candidate.point.y - 6)
    ctx.fillText(`t+${candidate.time.toExponential(2)}`, candidate.point.x + 14, candidate.point.y + 7)
  }
  ctx.restore()
}

function drawLaunchPreview(ctx: CanvasRenderingContext2D, emitter: EmitterSettings): void {
  const rad = (emitter.angleDeg * Math.PI) / 180
  const dir = { x: Math.cos(rad), y: Math.sin(rad) }
  const p = { x: emitter.x, y: emitter.y }
  ctx.save()
  ctx.strokeStyle = 'rgba(94,234,212,0.25)'
  ctx.setLineDash([5, 7])
  ctx.lineWidth = 1.2
  ctx.beginPath()
  ctx.moveTo(p.x, p.y)
  ctx.lineTo(p.x + dir.x * 1200, p.y + dir.y * 1200)
  ctx.stroke()
  ctx.restore()
}

function normalizeVec(v: Vec2): Vec2 {
  const l = Math.hypot(v.x, v.y)
  if (l === 0) return { x: 1, y: 0 }
  return { x: v.x / l, y: v.y / l }
}
