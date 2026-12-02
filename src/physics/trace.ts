import type { SimState } from './types'
import type { Vec2 } from './geometry'

/**
 * A trace leg is either a real flight polyline (launch → solid contacts →
 * current position) or a portal jump drawn as a distinct dashed link. Portal
 * jumps are never folded into the flight polyline, so a teleport is always
 * visually explained by the door event rather than an unexplained segment.
 */
export type TraceLeg =
  | { kind: 'flight'; points: Vec2[] }
  | { kind: 'jump'; from: Vec2; to: Vec2; contactIndex: number; portalIndex: number }

/**
 * Reconstructs the ordered trace using only recorded physics data (contact
 * instants and exact hit points / portal entry-exit pairs), never
 * interpolation between render frames.
 */
export function buildTraceLegs(state: SimState, start: Vec2): TraceLeg[] {
  const legs: TraceLeg[] = []
  let flight: Vec2[] = [{ x: start.x, y: start.y }]

  const flushFlight = () => {
    if (flight.length >= 2) legs.push({ kind: 'flight', points: flight })
    flight = []
  }

  for (const contact of state.contacts) {
    if (contact.entityKind === 'portal' && contact.portal) {
      // Finish the flight at the entry door, emit the zero-time jump, then
      // start the next flight at the exit door.
      flight.push({ x: contact.point.x, y: contact.point.y })
      flushFlight()
      legs.push({
        kind: 'jump',
        from: { ...contact.portal.entryPoint },
        to: { ...contact.portal.exitPoint },
        contactIndex: contact.index,
        portalIndex: contact.portal.portalIndex,
      })
      flight = [{ ...contact.portal.exitPoint }]
    } else {
      flight.push({ x: contact.point.x, y: contact.point.y })
    }
  }

  const last = flight[flight.length - 1]
  if (last && (Math.abs(state.pos.x - last.x) > 1e-9 || Math.abs(state.pos.y - last.y) > 1e-9)) {
    flight.push({ x: state.pos.x, y: state.pos.y })
  }
  flushFlight()
  return legs
}

/**
 * Flat polyline view kept for callers that only need the flown points. Portal
 * jumps are included as consecutive points (entry → exit); rendering should
 * prefer {@link buildTraceLegs} to style jumps differently.
 */
export function buildTrace(state: SimState, start: Vec2): Vec2[] {
  const points: Vec2[] = [{ x: start.x, y: start.y }]
  for (const leg of buildTraceLegs(state, start)) {
    if (leg.kind === 'flight') {
      for (const p of leg.points.slice(1)) points.push(p)
    } else {
      points.push({ ...leg.from }, { ...leg.to })
    }
  }
  return points
}
