import { PHYSICS as P, POWERTRAIN, SKILL_BALL, TICK_HZ } from '../config/defaults.ts'
import { bowlSlope, rampSurface } from './maps.ts'
import type { Arena, Point } from './maps.ts'
import type { Input, Rider, Trail, TrailPoint } from './protocol.ts'
import { driveTorque, startPowertrain, stepPowertrain } from './powertrain.ts'
const DT = 1 / TICK_HZ
export function clamp(n: number, min: number, max: number) { return Math.max(min, Math.min(max, n)) }
export function mix(a: number, b: number, t: number) { return a + (b - a) * t }
export function flightPitch(rider: Pick<Rider, 'vy'|'speed'>) {
  return clamp(-Math.atan2(rider.vy, rider.speed || 1), -.45, .42)
}
export function bodyAngles(arena: Arena | undefined, r: Rider, delta: number, dt: number, pitch: number, roll: number) {
  const bowl = arena?.bowlDepth && r.grounded ? arena : undefined
  const fx = Math.sin(r.yaw), fz = Math.cos(r.yaw)
  const tilt = bowl ? -Math.atan(bowlSlope(bowl, r.x, r.z, fx, fz)) : flightPitch(r)
  const bank = bowl ? Math.atan(bowlSlope(bowl, r.x, r.z, fz, -fx) * Math.cos(tilt)) : 0
  const lean = clamp(-delta * .14 / dt, -.55, .55)
  return { pitch: mix(pitch, tilt, 1 - Math.exp(-30 * dt)),
    roll: mix(roll, bank + lean, 1 - Math.exp(-(bowl ? 32 : 8) * dt)) }
}

// Same yaw/pitch/roll order as the bike transform. Capture fresh axes per
// sample so an old segment never reads the current rider's orientation.
export function trailPoint(arena: Arena | undefined, r: Pick<Rider, 'x'|'y'|'z'|'yaw'|'grounded'|'vy'|'speed'>,
  pitch?: number, roll = 0): TrailPoint {
  const s = Math.sin(r.yaw), c = Math.cos(r.yaw)
  if (pitch === undefined) {
    const slope = arena && r.grounded ? (arena.bowlDepth ? bowlSlope(arena, r.x, r.z, s, c)
      : rampSurface(arena, r.x, r.z).gradient * c) : 0
    pitch = r.grounded ? -Math.atan(slope) : flightPitch(r)
  }
  const sp = Math.sin(pitch), cp = Math.cos(pitch), sr = Math.sin(roll), cr = Math.cos(roll)
  const up = { x: -c * sr + s * sp * cr, y: cp * cr, z: s * sr + c * sp * cr }
  const right = { x: c * cr + s * sp * sr, y: cp * sr, z: -s * cr + c * sp * sr }
  const { y, z } = P.trailAnchor
  const p = { x: r.x + s * cp * z + up.x * y, y: r.y - sp * z + up.y * y,
    z: r.z + c * cp * z + up.z * y, up, right }
  if (arena?.bowlDepth && r.grounded) {
    const gx = bowlSlope(arena, r.x, r.z, 1, 0), gz = bowlSlope(arena, r.x, r.z, 0, 1)
    const lift = P.halfHeight / Math.hypot(gx, 1, gz)
    p.x -= gx * lift
    p.y += lift - P.halfHeight
    p.z -= gz * lift
  }
  return p
}
export function skillBallHit(start: Point, end: Point, center: Point) {
  const x = start.x - center.x, y = start.y - center.y, z = start.z - center.z
  const c = x * x + y * y + z * z - SKILL_BALL.collectRadius ** 2
  if (c <= 0) return 0
  const dx = end.x - start.x, dy = end.y - start.y, dz = end.z - start.z
  const a = dx * dx + dy * dy + dz * dz
  const b = x * dx + y * dy + z * dz
  if (!a || b >= 0) return
  const discriminant = b * b - a * c
  if (discriminant < 0) return
  const hit = (-b - Math.sqrt(discriminant)) / a
  if (hit <= 1) return hit
}
function turnOnImpact(yaw: number, vx: number, vz: number) {
  const side = vx * Math.cos(yaw) - vz * Math.sin(yaw)
  if (Math.abs(side) < 1.2) return yaw
  const forward = vx * Math.sin(yaw) + vz * Math.cos(yaw)
  return yaw + clamp(Math.atan2(side, forward), -P.impactYawLimit, P.impactYawLimit)
}
function slideAlongSurface(vx: number, vz: number, yaw: number, nx: number, nz: number, steer: number,
  lift: number | undefined, minimumSpeed: number) {
  const closing = -(vx * nx + vz * nz)
  if (closing <= 0) return [vx, vz, yaw, lift] as const
  let frontImpact = 0
  if (lift !== undefined && closing > P.wallLiftThreshold) {
    // A forward-rolling front tire meeting the wall can climb it briefly.
    const forwardX = Math.sin(yaw), forwardZ = Math.cos(yaw)
    const facing = Math.max(0, -(forwardX * nx + forwardZ * nz))
    const roll = vx * forwardX + vz * forwardZ
    frontImpact = Math.max(0, Math.min(roll, closing) - P.wallLiftThreshold) * facing
    lift = Math.max(lift, Math.min(P.maxWallLift, frontImpact * P.wallLiftScale))
  }
  const tangent = vx * nz - vz * nx
  const slide = Math.sign(tangent) * Math.max(0, Math.abs(tangent) - closing * P.wallFriction)
  const rebound = closing > P.bounceThreshold ? Math.min(P.maxWallRebound, closing * P.wallRestitution) : 0
  const incoming = Math.hypot(closing, tangent)
  const boost = Math.min(P.maxWallReboundBoost, frontImpact * P.wallReboundBoost)
  const retained = Math.min(incoming, minimumSpeed + P.wallReboundMargin + boost)
  if (retained > minimumSpeed && Math.hypot(slide, rebound) < retained) {
    // Redirect part of a hard impact along the wall so the bike can drive out.
    const side = Math.abs(tangent) > .6 ? Math.sign(tangent) : -Math.sign(steer) || 1
    const along = Math.max(Math.abs(slide), retained * .8)
    const outward = Math.sqrt(retained ** 2 - along ** 2)
    const nextX = nx * outward + nz * along * side
    const nextZ = nz * outward - nx * along * side
    return [nextX, nextZ, Math.atan2(nextX, nextZ), lift] as const
  }
  const nextX = nx * rebound + nz * slide
  const nextZ = nz * rebound - nx * slide
  return [nextX, nextZ, Math.abs(slide) > 1.2 ? turnOnImpact(yaw, nz * slide, -nx * slide) : yaw, lift] as const
}
function groundUnder(arena: Arena, x: number, z: number, bottom: number) {
  const surface = rampSurface(arena, x, z)
  for (const block of arena.obstacles) {
    if (bottom + .06 < block.h || Math.abs(x - block.x) > block.w / 2 || Math.abs(z - block.z) > block.d / 2) continue
    if (block.h > surface.y) return { y: block.h, gradient: 0, ramp: undefined }
  }
  return surface
}
// Full-lock turning rate on the deck, also used when planning a tight exit.
export function steeringRate(speed: number) {
  const highSpeedSteer = Math.max(0, speed - P.highSpeedSteerStart) / P.highSpeedSteerRange
  return P.turnRate * clamp(speed / 7, .16, 1) / ((1 + speed / 42) * (1 + highSpeedSteer ** 2))
}
export function drive(rider: Rider, input: Input, arena: Arena, dt = DT, minimumSpeed = P.trailSpeed): Rider {
  if (!rider.alive) return rider
  let { x, y, z, vx, vz, vy, yaw, grounded } = rider
  let skill = rider.skill
  let jump = false
  if (input.ability?.startsWith('activate:')) {
    const usedSeq = Number(input.ability.slice(9))
    if (Number.isSafeInteger(usedSeq) && usedSeq <= input.seq && usedSeq > (skill?.usedSeq ?? 0)) {
      const held = skill?.held
      jump = held === 'jump' && grounded
      const boostReady = held === 'boost' && grounded
      if (boostReady) {
        const speed = Math.hypot(vx, vz)
        const boost = SKILL_BALL.boostKmh / 3.6
        if (speed > .001) {
          const scale = 1 + boost / speed
          vx *= scale
          vz *= scale
        } else {
          vx = Math.sin(yaw) * boost
          vz = Math.cos(yaw) * boost
        }
      }
      // A rejected input is acknowledged too. Keep the last success across snapshots.
      skill = held && (jump || boostReady || held === 'flash')
        ? { usedSeq, lastUse: { seq: usedSeq, kind: held } }
        : { ...skill, usedSeq }
    }
  }
  let wallLift = grounded ? 0 : undefined
  const speed = Math.hypot(vx, vz)
  // Widen the steering arc at high speed before applying tire scrub.
  const yawRate = input.steer * (grounded ? steeringRate(speed) : arena.bowlDepth ? 2.6 : .55)
  const airResistance = P.airDrag * speed ** 2
  // Side load increases tire scrub. Tighter or faster turns dissipate more energy.
  const tireLoss = grounded ? P.corneringDrag * (speed * yawRate) ** 2 : 0
  const resistance = P.drag + P.linearDrag * speed + airResistance + tireLoss
  const powertrain = stepPowertrain(rider.powertrain ?? startPowertrain(speed), speed,
    Math.max(input.throttle, input.auto ? 1 : 0), input.brake, grounded, dt)
  const oldGround = groundUnder(arena, x, z, y - P.halfHeight)
  let roadHeading = yaw
  let horizontal = 1
  if (grounded) {
    const thrust = input.brake > .03 ? -P.braking * input.brake : P.acceleration * driveTorque(powertrain, speed)
    const engineBrake = (1 - powertrain.load) * (powertrain.rpm / POWERTRAIN.redline) * Math.min(1, speed / 4) * 1.65
    const nextSpeed = Math.max(0, speed + (thrust - resistance - engineBrake) * dt)
    yaw += yawRate * dt
    const grip = 1 - Math.exp(-16 * dt)
    vx = mix(vx, Math.sin(yaw) * nextSpeed, grip)
    vz = mix(vz, Math.cos(yaw) * nextSpeed, grip)
    const current = Math.hypot(vx, vz)
    if (current > .0001) { vx *= nextSpeed / current; vz *= nextSpeed / current }
    if (arena.bowlDepth) {
      // Resolve road speed into a world velocity, then apply gravity along
      // the tangent. The surface reaction cancels only the normal component.
      roadHeading = Math.atan2(vx, vz)
      const gx = bowlSlope(arena, x, z, 1, 0), gz = bowlSlope(arena, x, z, 0, 1)
      const rise = gx * vx + gz * vz
      const scale = nextSpeed ? nextSpeed / Math.hypot(nextSpeed, rise) : 1
      const impulse = P.gravity * dt / (1 + gx * gx + gz * gz)
      vx = vx * scale - gx * impulse
      vz = vz * scale - gz * impulse
      vy = gx * vx + gz * vz
    } else vy = vz * oldGround.gradient
  } else {
    // Steering rotates the chassis only. Horizontal momentum persists until contact.
    vy -= P.gravity * dt
    yaw += yawRate * dt
  }
  x += vx * dt
  z += vz * dt
  let surface = groundUnder(arena, x, z, y - P.halfHeight)
  if (surface.ramp && surface.ramp !== oldGround.ramp && surface.y > y - P.halfHeight + .3) {
    const ramp = surface.ramp
    if (Math.abs(rider.x - ramp.x) > ramp.w / 2) {
      x = rider.x
      ;[vx, vz, yaw, wallLift] = slideAlongSurface(vx, vz, yaw, Math.sign(rider.x - ramp.x), 0, input.steer, wallLift, minimumSpeed)
    } else {
      z = rider.z
      ;[vx, vz, yaw, wallLift] = slideAlongSurface(vx, vz, yaw, 0, Math.sign(rider.z - ramp.z) || -ramp.direction, input.steer, wallLift, minimumSpeed)
    }
    surface = groundUnder(arena, x, z, y - P.halfHeight)
  }
  if (grounded) {
    if (surface.y === -Infinity || (!arena.bowlDepth && surface.y + .07 < oldGround.y + vy * dt)) {
      grounded = false
      y += vy * dt
    } else {
      y = surface.y + P.halfHeight
      if (arena.bowlDepth) {
        // Transport momentum onto the new tangent instead of steering back
        // to the old compass heading on every tick of a curved traverse.
        const gx = bowlSlope(arena, x, z, 1, 0), gz = bowlSlope(arena, x, z, 0, 1)
        const speed3D = Math.hypot(vx, vy, vz)
        const normal = (vy - gx * vx - gz * vz) / (1 + gx * gx + gz * gz)
        vx += gx * normal
        vz += gz * normal
        vy -= normal
        const run = Math.hypot(vx, vz)
        if (run > 1e-8) {
          const turn = Math.atan2(vx, vz) - roadHeading
          if (speed > .001) yaw += Math.atan2(Math.sin(turn), Math.cos(turn))
          // Store road speed for the gearbox, but launch with world velocity.
          horizontal = run / Math.hypot(run, vy)
          vy *= speed3D * horizontal / run
          vx /= horizontal
          vz /= horizontal
        }
      }
    }
  } else {
    y += vy * dt
    const climb = arena.bowlDepth ? bowlSlope(arena, x, z, vx, vz) : vz * surface.gradient
    const above = !arena.bowlDepth || rider.y >= (oldGround.y === -Infinity ? arena.bowlDepth : oldGround.y) + P.halfHeight - .001
    if (above && y <= surface.y + P.halfHeight && vy <= climb) {
      if (arena.bowlDepth) {
        const run = Math.hypot(vx, vz)
        if (run > .001) {
          const scale = Math.hypot(run, vy) / run
          vx *= scale
          vz *= scale
        }
      }
      grounded = true
      wallLift = 0
      y = surface.y + P.halfHeight
      vy = 0
    }
  }
  const edge = arena.half - P.radius
  if (!arena.bowlDepth && Math.abs(x) > edge) {
    x = clamp(x, -edge, edge)
    ;[vx, vz, yaw, wallLift] = slideAlongSurface(vx, vz, yaw, -Math.sign(x), 0, input.steer, wallLift, minimumSpeed)
  }
  if (!arena.bowlDepth && Math.abs(z) > edge) {
    z = clamp(z, -edge, edge)
    ;[vx, vz, yaw, wallLift] = slideAlongSurface(vx, vz, yaw, 0, -Math.sign(z), input.steer, wallLift, minimumSpeed)
  }
  for (const o of arena.obstacles) {
    if (y - P.halfHeight + .001 >= o.h) continue
    const dx = o.w / 2 + P.radius - Math.abs(x - o.x)
    const dz = o.d / 2 + P.radius - Math.abs(z - o.z)
    if (dx <= 0 || dz <= 0) continue
    if (dx < dz) {
      const normal = Math.sign(x - o.x) || 1
      x += dx * normal
      ;[vx, vz, yaw, wallLift] = slideAlongSurface(vx, vz, yaw, normal, 0, input.steer, wallLift, minimumSpeed)
    } else {
      const normal = Math.sign(z - o.z) || 1
      z += dz * normal
      ;[vx, vz, yaw, wallLift] = slideAlongSurface(vx, vz, yaw, 0, normal, input.steer, wallLift, minimumSpeed)
    }
  }
  if (wallLift || jump) {
    if (grounded) { vx *= horizontal; vz *= horizontal }
    grounded = false
    vy = Math.max(0, vy) + Math.max(wallLift ?? 0, jump ? SKILL_BALL.jumpSpeed : 0)
  }
  const roadSpeed = arena.bowlDepth && !grounded ? Math.hypot(vx, vy, vz) : Math.hypot(vx, vz)
  return { ...rider, x, y, z, vx, vz, vy, yaw, grounded, speed: roadSpeed, ack: input.seq, powertrain, ...(skill ? { skill } : {}) }
}
export function collideVehicles(a: Rider, b: Rider) {
  if (!a.alive || !b.alive || Math.abs(a.y - b.y) > P.halfHeight * 2) return false
  const d = Math.hypot(a.x - b.x, a.z - b.z)
  if (d >= P.radius * 2) return false
  const nx = d > .0001 ? (a.x - b.x) / d : 1
  const nz = d > .0001 ? (a.z - b.z) / d : 0
  const overlap = (P.radius * 2 - d) / 2
  a.x += nx * overlap
  a.z += nz * overlap
  b.x -= nx * overlap
  b.z -= nz * overlap
  const closing = (a.vx - b.vx) * nx + (a.vz - b.vz) * nz
  if (closing >= 0) return false
  const normalImpulse = -closing * (Math.abs(closing) > P.bounceThreshold ? 1 + P.vehicleRestitution : 1) / 2
  const tangentSpeed = (a.vx - b.vx) * nz - (a.vz - b.vz) * nx
  const friction = normalImpulse * P.vehicleFriction
  const tangentImpulse = clamp(-tangentSpeed / 2, -friction, friction)
  const impulseX = normalImpulse * nx + tangentImpulse * nz
  const impulseZ = normalImpulse * nz - tangentImpulse * nx
  a.vx += impulseX
  a.vz += impulseZ
  b.vx -= impulseX
  b.vz -= impulseZ
  for (const r of [a, b]) {
    r.speed = Math.hypot(r.vx, r.vz)
    r.yaw = turnOnImpact(r.yaw, r.vx, r.vz)
  }
  return true
}
// Sweep the rider box against a triangle of the tilted ribbon. Intersect
// the time intervals on the box axes, triangle normal and edge cross axes.
function sweepTriangle(start: Point, end: Point, a: Point, b: Point, c: Point, radius: number) {
  let enter = 0, exit = 1
  const dx = end.x - start.x, dy = end.y - start.y, dz = end.z - start.z
  function axis(x: number, y: number, z: number) {
    const pad = (radius + P.wallThickness / 2) * (Math.abs(x) + Math.abs(z))
      + (P.halfHeight + P.wallThickness / 2) * Math.abs(y)
    const u = x * a.x + y * a.y + z * a.z, v = x * b.x + y * b.y + z * b.z, w = x * c.x + y * c.y + z * c.z
    const origin = x * start.x + y * start.y + z * start.z
    const low = Math.min(u, v, w) - origin - pad, high = Math.max(u, v, w) - origin + pad
    const rate = dx * x + dy * y + dz * z
    if (Math.abs(rate) < 1e-10) return low <= 0 && high >= 0
    enter = Math.max(enter, (rate > 0 ? low : high) / rate)
    exit = Math.min(exit, (rate > 0 ? high : low) / rate)
    return enter <= exit
  }
  function edge(x: number, y: number, z: number) {
    return axis(0, z, -y) && axis(-z, 0, x) && axis(y, -x, 0)
  }
  const x = b.x - a.x, y = b.y - a.y, z = b.z - a.z
  const i = c.x - a.x, j = c.y - a.y, k = c.z - a.z
  if (axis(1, 0, 0) && axis(0, 1, 0) && axis(0, 0, 1)
    && axis(y * k - z * j, z * i - x * k, x * j - y * i)
    && edge(x, y, z) && edge(i, j, k) && edge(i - x, j - y, k - z)) return enter
  return Infinity
}
function wallTop(p: TrailPoint) {
  const up = p.up ?? { x: 0, y: 1, z: 0 }
  return { x: p.x + up.x * P.wallHeight, y: p.y + up.y * P.wallHeight, z: p.z + up.z * P.wallHeight }
}
// Parametric segment clipping against a convex volume. The wall has sloped
// top/bottom planes and a bounded horizontal footprint, shared with rendering.
export function wallHit(start: Point, end: Point, trail: Trail, margin = 0): number | undefined {
  const radius = P.radius + margin
  // Reject segments outside the expanded horizontal bounds before clipping against the sloped planes.
  const tilted = (trail.a.up?.y ?? 1) < .999999 || (trail.b.up?.y ?? 1) < .999999
  const pad = (tilted ? radius + P.wallHeight : radius * Math.SQRT2) + P.wallThickness / 2
  if (Math.max(start.x, end.x) < Math.min(trail.a.x, trail.b.x) - pad
      || Math.min(start.x, end.x) > Math.max(trail.a.x, trail.b.x) + pad
      || Math.max(start.z, end.z) < Math.min(trail.a.z, trail.b.z) - pad
      || Math.min(start.z, end.z) > Math.max(trail.a.z, trail.b.z) + pad) return
  if (tilted) {
    const topA = wallTop(trail.a), topB = wallTop(trail.b)
    // Reject against the actual ribbon bounds before projecting the box
    // onto the two triangles' separating axes. Important for near misses.
    const horizontal = radius + P.wallThickness / 2
    const vertical = P.halfHeight + P.wallThickness / 2
    if (Math.max(start.x, end.x) < Math.min(trail.a.x, trail.b.x, topA.x, topB.x) - horizontal
        || Math.min(start.x, end.x) > Math.max(trail.a.x, trail.b.x, topA.x, topB.x) + horizontal
        || Math.max(start.z, end.z) < Math.min(trail.a.z, trail.b.z, topA.z, topB.z) - horizontal
        || Math.min(start.z, end.z) > Math.max(trail.a.z, trail.b.z, topA.z, topB.z) + horizontal
        || Math.max(start.y, end.y) < Math.min(trail.a.y, trail.b.y, topA.y, topB.y) - vertical
        || Math.min(start.y, end.y) > Math.max(trail.a.y, trail.b.y, topA.y, topB.y) + vertical) return
    const hit = Math.min(sweepTriangle(start, end, trail.a, trail.b, topA, radius),
      sweepTriangle(start, end, topA, trail.b, topB, radius))
    return Number.isFinite(hit) ? hit : undefined
  }
  const dx = trail.b.x - trail.a.x
  const dz = trail.b.z - trail.a.z
  const length = Math.hypot(dx, dz)
  if (length < .00001) return
  const ux = dx / length
  const uz = dz / length
  const dy = trail.b.y - trail.a.y
  const local = (point: Point) => {
    const x = point.x - trail.a.x
    const z = point.z - trail.a.z
    const along = x * ux + z * uz
    return [along, x * uz - z * ux, point.y - trail.a.y - dy * along / length]
  }
  const a = local(start)
  const b = local(end)
  const low = [-radius, -radius - P.wallThickness / 2, -P.halfHeight]
  const high = [length + radius, radius + P.wallThickness / 2, P.wallHeight + P.halfHeight]
  let enter = 0
  let exit = 1
  for (let i = 0; i < 3; i++) {
    const delta = b[i] - a[i]
    if (Math.abs(delta) < .000001) {
      if (a[i] < low[i] || a[i] > high[i]) return
      continue
    }
    const first = (low[i] - a[i]) / delta
    const last = (high[i] - a[i]) / delta
    enter = Math.max(enter, Math.min(first, last))
    exit = Math.min(exit, Math.max(first, last))
    if (enter > exit) return
  }
  return enter
}

export function wallIsAirborneAtHit(start: Point, end: Point, trail: Trail, arena: Arena) {
  const hit = wallHit(start, end, trail)
  if (hit === undefined) return false
  const dx = trail.b.x - trail.a.x, dz = trail.b.z - trail.a.z
  const x = mix(start.x, end.x, hit), z = mix(start.z, end.z, hit)
  const along = clamp(((x - trail.a.x) * dx + (z - trail.a.z) * dz) / (dx * dx + dz * dz), 0, 1)
  const bottom = mix(trail.a.y, trail.b.y, along)
  return bottom - groundUnder(arena, mix(trail.a.x, trail.b.x, along), mix(trail.a.z, trail.b.z, along), bottom).y > .4
}

