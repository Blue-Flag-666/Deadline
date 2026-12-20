import type { Arena, Point } from '../shared/maps.ts'
import { bowlArcRadius } from '../shared/maps.ts'
import { CAMERA } from '../config/defaults.ts'

export const RAIL = { width: 1.1, top: 1.25 }
const trim = .08
const cap = .15
const helmetClearance = CAMERA.chaseMinDistance * Math.sin(CAMERA.chasePitch)

type Face = 'x' | 'z' | 'top'

function smoothStep(value: number) {
  const t = Math.max(0, Math.min(1, value))
  return t * t * (3 - 2 * t)
}

export class ChaseCollision {
  private fraction = 1
  private shoulder = 0
  private readonly hit = { face: 'top' as Face }
  private readonly pivot = { x: 0, y: 0, z: 0 }

  reset() {
    this.fraction = 1
    this.shoulder = 0
  }

  resolve(arena: Arena, center: Point, eye: Point, margin: number, dt: number) {
    const focus = this.pivot
    focus.x = center.x
    focus.y = center.y
    focus.z = center.z
    const dx = eye.x - focus.x, dy = eye.y - focus.y, dz = eye.z - focus.z
    // Ramp side collisions use the bike centre. Keep the camera pivot outside
    // the near-plane padding even when the bike is right against a ramp.
    for (const ramp of arena.ramps) {
      const u = focus.x - ramp.x, v = focus.z - ramp.z
      const gapX = Math.abs(u) - ramp.w / 2, gapZ = Math.abs(v) - ramp.d / 2
      const pad = margin + trim + .001
      if (Math.max(gapX, gapZ) >= pad) continue
      const slope = ramp.direction * ramp.h / ramp.d
      if (focus.y > ramp.h / 2 + slope * v + cap + margin * Math.hypot(1, slope)) continue
      if (gapX >= gapZ) focus.x += Math.sign(u) * (pad - gapX)
      else focus.z += Math.sign(v) * (pad - gapZ)
    }
    eye.x = focus.x + dx
    eye.z = focus.z + dz
    const recovery = Math.exp(-9 * dt)
    let limit = cameraFraction(arena, focus, eye, margin, this.hit)
    if (!arena.bowlDepth && (limit < 1 || this.shoulder)) {
      // Slide sideways in camera space. The rider can move across the frame
      // without moving the horizon or changing the distance along the sightline.
      const span = Math.hypot(dx, dz) || 1
      const rightX = -dz / span, rightZ = dx / span
      const across = this.hit.face === 'x' ? rightX : rightZ
      if (limit < 1 && this.hit.face !== 'top') {
        const normal = this.hit.face === 'x' ? dx : dz
        // Full travel when skimming a face, straight retraction when backing
        // into it. Blend the travel first so even a tiny gap closes smoothly.
        const slide = smoothStep((.72 - Math.abs(normal) / span) / .4)
        const travel = limit + (1 - limit) * slide
        this.shoulder = slide > 0 && across ? (limit - travel) * normal / (across * travel) : 0
        limit = travel
      } else {
        this.shoulder *= recovery
        if (Math.abs(this.shoulder) < .001) this.shoulder = 0
      }
      if (this.shoulder) {
        eye.x += rightX * this.shoulder
        eye.z += rightZ * this.shoulder
        // A second face or a sloping ramp can obstruct the shifted ray.
        limit = Math.min(limit, cameraFraction(arena, focus, eye, margin))
      }
    }
    this.fraction = Math.min(limit, 1 - (1 - this.fraction) * recovery)
    eye.x = focus.x + (eye.x - focus.x) * this.fraction
    // When backing into a tall wall keep the road visible over the helmet.
    // Only shorten the vertical rise down to the available headroom.
    const rise = dy * this.fraction
    eye.y = focus.y + (arena.bowlDepth ? rise : Math.max(Math.min(dy, helmetClearance), rise))
    eye.z = focus.z + (eye.z - focus.z) * this.fraction
  }
}

// Clip the focus-to-camera segment against padded solid geometry. The padding
// covers the near plane and the decorative caps above the collision surfaces.
export function cameraFraction(arena: Arena, focus: Point, eye: Point, margin: number, hit?: { face: Face }) {
  const dx = eye.x - focus.x, dy = eye.y - focus.y, dz = eye.z - focus.z
  if (arena.bowlDepth) {
    const arc = bowlArcRadius(arena)
    const flat = arena.bowlFlat ?? 0
    function clear(t: number) {
      const y = focus.y + dy * t
      if (y > arena.bowlDepth! + margin) return true
      const radius = Math.hypot(focus.x + dx * t, focus.z + dz * t)
      return Math.hypot(Math.max(0, radius - flat), arc - y) <= arc - margin
    }
    // The inner surface is convex, so the segment is safe if both ends are.
    if (clear(1) || !clear(0)) return 1
    let lo = 0, hi = 1
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2
      if (clear(mid)) lo = mid
      else hi = mid
    }
    return lo
  }

  let limit = 1
  // Once the near plane clears the low rail, progressively allow overhang.
  // A hard height threshold would pop the camera in and out during a drag.
  const overhang = smoothStep((eye.y - RAIL.top - margin) / CAMERA.chaseMinDistance)
  const edge = arena.half - margin + overhang * CAMERA.chaseDistance
  for (const axis of ['x', 'z'] as const) {
    if (Math.abs(eye[axis]) <= edge) continue
    const toward = eye[axis] - focus[axis]
    if (toward * eye[axis] <= 0) continue
    const t = (Math.sign(toward) * edge - focus[axis]) / toward
    if (t < limit) {
      limit = t
      if (hit) hit.face = axis
    }
  }

  let enter = 0, exit = 1
  let face: Face = 'top'
  // Intersect the interval with value + rate * t <= 0.
  function clip(value: number, rate: number, axis: Face) {
    if (rate > 0) exit = Math.min(exit, -value / rate)
    else if (rate < 0) {
      if (-value / rate >= enter) { enter = -value / rate; face = axis }
    } else if (value > 0) return false
    return enter <= exit
  }
  function solid(x: number, z: number, w: number, d: number, h: number, slope = 0) {
    enter = 0
    exit = limit
    face = 'top'
    const u = focus.x - x, v = focus.z - z
    const a = w / 2 + margin + trim, b = d / 2 + margin + trim
    if (!clip(u - a, dx, 'x') || !clip(-u - a, -dx, 'x') || !clip(v - b, dz, 'z') || !clip(-v - b, -dz, 'z')) return
    const height = focus.y - h - slope * v - cap - margin * Math.hypot(1, slope)
    const climb = dy - slope * dz
    const clearance = height + enter * climb
    if (climb >= 0 && clearance > 0) {
      // Ease into retraction just before a steep orbit meets the upper lip.
      // Otherwise the ray goes from clear to half its length in one frame.
      const easing = Math.max(.6, climb * .25)
      if (!hit || enter === 0 || clearance >= easing) return
      enter += (1 - enter) * smoothStep(clearance / easing)
    } else if (!clip(height, climb, 'top')) return
    if (enter >= limit) return
    limit = enter
    if (hit) hit.face = face
  }
  for (const o of arena.obstacles) solid(o.x, o.z, o.w, o.d, o.h)
  for (const r of arena.ramps) solid(r.x, r.z, r.w, r.d, r.h / 2, r.direction * r.h / r.d)
  return Math.max(0, limit)
}
