import { PHYSICS } from '../config/defaults.ts'

const jumpAttemptInterval = 7

export const SHOWCASE = {
  radius: 55, spin: .44, laneOffset: 2.25, stagger: -.039,
  attemptInterval: jumpAttemptInterval, jumpChance: jumpAttemptInterval / 90, jumpDuration: 1.45, jumpHeight: 2.65,
}

export type ShowcaseJump = { start: number; takeoffSide: number }

export function showcasePose(time: number, side: number, jump?: ShowcaseJump) {
  const progress = jump ? Math.max(0, Math.min(1, (time - jump.start) / SHOWCASE.jumpDuration)) : 0
  const curve = progress ** 3 * (10 - 15 * progress + 6 * progress ** 2)
  const lane = side * (1 - 2 * curve)
  const laneRate = -60 * side * (progress * (1 - progress)) ** 2 / SHOWCASE.jumpDuration
  const airborne = jump?.takeoffSide === side && progress > 0 && progress < 1
  const height = airborne ? 4 * SHOWCASE.jumpHeight * progress * (1 - progress) : 0
  const vy = airborne ? 4 * SHOWCASE.jumpHeight * (1 - 2 * progress) / SHOWCASE.jumpDuration : 0
  const phase = time * SHOWCASE.spin + lane * SHOWCASE.stagger
  const radius = SHOWCASE.radius + lane * SHOWCASE.laneOffset
  const radiusVelocity = laneRate * SHOWCASE.laneOffset
  const spin = SHOWCASE.spin + laneRate * SHOWCASE.stagger
  const sin = Math.sin(phase), cos = Math.cos(phase)
  const vx = radiusVelocity * sin + radius * spin * cos
  const vz = radiusVelocity * cos - radius * spin * sin
  return { x: radius * sin, y: PHYSICS.halfHeight + height, z: radius * cos,
    vx, vy, vz, yaw: Math.atan2(vx, vz), speed: Math.hypot(vx, vz), grounded: !airborne }
}
