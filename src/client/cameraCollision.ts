import type { Arena, Point } from '../shared/maps.ts'
import { bowlArcRadius } from '../shared/maps.ts'

// Clip the focus-to-camera segment against padded solid geometry. The padding
// covers the near plane and the decorative caps above the collision surfaces.
export function cameraFraction(arena: Arena, focus: Point, eye: Point, margin: number) {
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
  // Keep the eye inside the outer rail even when the rider is flush against it.
  const edge = arena.half - .55 - margin
  if (Math.abs(eye.x) > edge && dx * eye.x > 0) limit = Math.min(limit, (Math.sign(dx) * edge - focus.x) / dx)
  if (Math.abs(eye.z) > edge && dz * eye.z > 0) limit = Math.min(limit, (Math.sign(dz) * edge - focus.z) / dz)

  let enter = 0, exit = 1
  // Intersect the interval with value + rate * t <= 0.
  function clip(value: number, rate: number) {
    if (rate > 0) exit = Math.min(exit, -value / rate)
    else if (rate < 0) enter = Math.max(enter, -value / rate)
    else if (value > 0) return false
    return enter <= exit
  }
  function solid(x: number, z: number, w: number, d: number, h: number, slope = 0) {
    enter = 0
    exit = limit
    const u = focus.x - x, v = focus.z - z
    const a = w / 2 + margin + .08, b = d / 2 + margin + .08
    if (clip(u - a, dx) && clip(-u - a, -dx) && clip(v - b, dz) && clip(-v - b, -dz)
        && clip(focus.y - h - slope * v - .15 - margin * Math.hypot(1, slope), dy - slope * dz)) {
      limit = enter
    }
  }
  for (const o of arena.obstacles) solid(o.x, o.z, o.w, o.d, o.h)
  for (const r of arena.ramps) solid(r.x, r.z, r.w, r.d, r.h / 2, r.direction * r.h / r.d)
  return Math.max(0, limit)
}
