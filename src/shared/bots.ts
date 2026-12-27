import { FLASH, PHYSICS as P, SUDDEN_DEATH_OUTSIDE_TIME, TICK_HZ, type Rules } from '../config/defaults.ts'
import { blockedByTerrain, rampSurface } from './maps.ts'
import type { Arena, PickupSpawn, Point, Ramp } from './maps.ts'
import { clamp, drive, skillBallHit, steeringRate } from './physics.ts'
import { NEUTRAL } from './protocol.ts'
import type { Input, Rider, SkillBall } from './protocol.ts'

const PATH_HZ = 30
const DT = 1 / PATH_HZ
export const BOT_STEP_TICKS = TICK_HZ / PATH_HZ
const WALL_PROBE_STEPS = 5
const HISTORY_STEP = Math.round(TICK_HZ * .17)
const BLIND_DECISION_TICKS = TICK_HZ / 6
const SOLID_BUFFER = 8
const TURNS = [0, -.26, .26, -.59, .59, -1, 1]
const TIGHT_TURNS = [-1, 1, -.62, .62]
const PROFILES = [
  { decisionTicks: 32, steps: 26, pace: .74, range: 26, pursuit: .05, cut: .32, turnTo: 0, edgeRisk: .86 },
  { decisionTicks: 22, steps: 32, pace: .88, range: 58, pursuit: .22, cut: .76, turnTo: 2, edgeRisk: .46 },
  { decisionTicks: 15, steps: 37, pace: .96, range: Infinity, pursuit: .29, cut: 1, turnTo: 6, edgeRisk: .18 },
]

type Visit = { x: number; z: number; yaw: number; tick: number }
type Memory = { input: Input; visits: Visit[]; target?: string; seen: Map<string, { yaw: number; tick: number }> }
type Plan = { steer: number; pace: number; brake: number; ability?: string; exitCut?: boolean; followAim?: boolean; launch?: boolean; unwind?: number }
type Evaluation = { input: Input; score: number; safeSteps: number; crossing: number; trapped: boolean }
type Profile = typeof PROFILES[number]
type Target = { rider: Rider; distance: number; pressure: number; aimX: number; aimZ: number }
export type SafeZone = { ring: number; outsideTicks: number; closing: number; suddenIn: number }
type Lane = { other: Rider; fx: number; fz: number; speed: number; turn: number; starts: number }
type PickupRoute = { point: Point; ramp: Ramp; slot: { ball?: SkillBall } }
type Outlook = { zone?: SafeZone; opponent?: Target; lanes: Lane[]; pickup?: PickupRoute; probe: WallSensor; blindAge?: number }
export type WallProbe = { hit: number; close: boolean; ownParallel?: boolean }
export type WallSensor = (path: Rider[], endTick: number, checkSpace: boolean) => WallProbe
type BlindDrive = {
  start: number; tick: number; last: Input; input: Input; speed: number; panic: number
  forecast?: { self: Rider; at: number; next: number; outlook: Outlook; memory: Memory }
}
function angleDifference(from: number, to: number) {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from))
}

export class BotDrivers {
  private readonly memory = new Map<string, Memory>()
  private readonly blinded = new Map<string, BlindDrive>()
  private readonly arena: Arena
  private readonly minimumSpeed: number
  private readonly rules: Rules
  private readonly routes: PickupRoute[] = []
  private readonly probeWalls: WallSensor
  constructor(arena: Arena, rules: Rules,
    slots: { spawn: PickupSpawn; ball?: SkillBall }[],
    probeWalls: WallSensor) {
    this.arena = arena
    this.minimumSpeed = rules.minimumSpeed / 3.6
    this.rules = rules
    this.probeWalls = probeWalls
    for (const slot of slots) {
      const point = slot.spawn.position
      const ramp = arena.ramps.find(r => Math.abs(point.x - r.x) < r.w / 2
        && (point.z - r.z) * r.direction > r.d / 2 && (point.z - r.z) * r.direction < r.d / 2 + 24)
      if (ramp) this.routes.push({ point, ramp, slot })
    }
  }
  reset(id: string) {
    this.memory.delete(id)
    this.blinded.delete(id)
  }

  private memoryFor(id: string) {
    let memory = this.memory.get(id)
    if (!memory) {
      memory = { input: { ...NEUTRAL, throttle: 1 }, visits: [], seen: new Map() }
      this.memory.set(id, memory)
    }
    return memory
  }

  // Bots have no viewport. Approximate a forward-facing 90 degree camera at helmet height.
  sees(viewer: Rider, source: Rider) {
    const dx = source.x - viewer.x, dz = source.z - viewer.z, dy = source.y - viewer.y
    const forward = dx * Math.sin(viewer.yaw) + dz * Math.cos(viewer.yaw)
    if (forward < Math.abs(dx * Math.cos(viewer.yaw) - dz * Math.sin(viewer.yaw))
        || Math.abs(dy) > forward * .5625 + .8) return false
    return !blockedByTerrain(this.arena, { x: viewer.x, y: viewer.y + .82, z: viewer.z },
      { x: source.x, y: source.y + .82, z: source.z })
  }
  flash(rider: Rider, riders: readonly Rider[], tick: number, zone: SafeZone | undefined, rememberWalls: () => WallSensor) {
    const previous = this.blinded.get(rider.id)
    if (previous && tick - previous.tick <= FLASH.hold * TICK_HZ) {
      previous.tick = tick // Extend blindness without granting a fresh observation.
      return
    }
    const memory = this.memoryFor(rider.id)
    const last = memory.input
    const slot = riders.indexOf(rider)
    const panic = rider.bot === 1 ? Math.sign(last.steer) || ((slot + tick) % 2 ? 1 : -1) : 0
    const input = { ...NEUTRAL, steer: last.steer, throttle: last.throttle, brake: last.brake }
    const blind: BlindDrive = { start: tick, tick, last: input, input, panic, speed: rider.speed }
    if (rider.bot === 3) {
      // The flash is resolved after inputs, using pre-move positions. Account
      // for the action already sent, including any skill spent on this tick.
      const self = drive(rider, last, this.arena, 1 / TICK_HZ, this.minimumSpeed)
      if (self.skill) self.skill = { ...self.skill }
      const lanes = this.lanes(rider, riders, memory, tick, PROFILES[2]).map(lane => ({ ...lane, other: { ...lane.other } }))
      // Stagger the first reaction when a single flash hits several experts.
      blind.forecast = { self, memory, at: tick + 1, next: tick + 16 + slot * 3,
        outlook: { lanes, zone: zone && { ...zone }, probe: rememberWalls() } }
    }
    this.blinded.set(rider.id, blind)
  }

  // This path receives no live rider, opponents, skill spawns or zone. Even an
  // unexpected collision cannot correct the expert's estimate until vision returns.
  private blindInput(blind: BlindDrive, tick: number): Input {
    const age = (tick - blind.start) / TICK_HZ
    const { last, speed, panic, forecast } = blind
    if (forecast) {
      if (tick < forecast.next) return blind.input
      const { memory, outlook } = forecast
      const zone = outlook.zone && { ...outlook.zone }
      while (forecast.at < tick) {
        const step = Math.min(BOT_STEP_TICKS, tick - forecast.at)
        const self = forecast.self = drive(forecast.self, blind.input, this.arena, step / TICK_HZ, this.minimumSpeed)
        forecast.at += step
        if (zone && outlook.zone) {
          const elapsed = (forecast.at - blind.start) / TICK_HZ
          zone.ring = Math.max(0, outlook.zone.ring - elapsed * zone.closing)
          zone.suddenIn = outlook.zone.suddenIn - elapsed
          if (zone.suddenIn <= 0) {
            zone.outsideTicks = SUDDEN_DEATH_OUTSIDE_TIME * TICK_HZ
            if (zone.suddenIn > -step / TICK_HZ) self.out = 0
          }
          self.out = Math.hypot(self.x - this.arena.center.x, self.z - this.arena.center.z) > zone.ring ? self.out + step : 0
        }
      }
      forecast.next = tick + BLIND_DECISION_TICKS
      this.noteVisit(forecast.self, memory, tick)
      return this.choose(forecast.self, tick, memory, PROFILES[2], { ...outlook, zone, blindAge: age })
    }
    const slow = speed < this.minimumSpeed + 6
    if (panic) {
      // Beginners flinch, then overcorrect before settling down.
      const steer = age < .13 ? last.steer : panic * (age < .52 ? .85 : age < .82 ? -.52 : .12)
      const brake = !slow && age > .13 && age < .42 ? .48 : 0
      return { ...NEUTRAL, steer, brake, throttle: brake ? 0 : slow ? .7 : .36 }
    }
    // Standard riders finish the remembered arc, then coast out of it.
    const brake = slow || age > .32 ? 0 : Math.min(.35, last.brake)
    return { ...NEUTRAL, steer: last.steer * clamp((1.05 - age) / .7, 0, 1),
      brake, throttle: brake ? 0 : slow ? .68 : age < .65 ? .08 : .3 }
  }

  input(rider: Rider, riders: readonly Rider[], tick: number, zone?: SafeZone): Input {
    const blind = this.blinded.get(rider.id)
    const elapsed = blind ? (tick - blind.tick) / TICK_HZ : Infinity
    if (blind && elapsed <= FLASH.hold) {
      blind.input = this.blindInput(blind, tick)
      return blind.input
    }
    if (blind && elapsed >= FLASH.hold + FLASH.fade) this.blinded.delete(rider.id)
    const plan = this.plan(rider, riders, tick, zone)
    if (blind && elapsed < FLASH.hold + FLASH.fade) {
      const recovery = (elapsed - FLASH.hold) / FLASH.fade
      return { ...plan, steer: blind.input.steer + (plan.steer - blind.input.steer) * recovery,
        brake: blind.input.brake + (plan.brake - blind.input.brake) * recovery,
        throttle: blind.input.throttle + (plan.throttle - blind.input.throttle) * recovery }
    }
    return plan
  }

  private plan(rider: Rider, riders: readonly Rider[], tick: number, zone?: SafeZone): Input {
    const memory = this.memoryFor(rider.id)
    const profile = PROFILES[clamp((rider.bot ?? 1) - 1, 0, PROFILES.length - 1)]
    // Stagger planning across the interval, especially after a standing start.
    const offset = Math.floor(riders.indexOf(rider) * profile.decisionTicks / riders.length)
    if ((tick + offset) % profile.decisionTicks !== 0 && (memory.visits.length || rider.speed < 2)) return memory.input
    this.noteVisit(rider, memory, tick)
    const target = this.opponent(rider, riders, tick, profile, memory.target)
    memory.target = target?.rider.id
    const pickup = this.pickupRoute(rider, target, profile, zone)
    return this.choose(rider, tick, memory, profile, { zone, opponent: target, pickup,
      lanes: this.lanes(rider, riders, memory, tick, profile), probe: this.probeWalls })
  }

  private noteVisit(rider: Rider, { visits }: Memory, tick: number) {
    const last = visits.at(-1)
    if (last && tick - last.tick < HISTORY_STEP) return
    const yaw = last ? last.yaw + angleDifference(last.yaw, rider.yaw) : rider.yaw
    visits.push({ x: rider.x, z: rider.z, yaw, tick })
    if (visits.length > 19) visits.shift()
  }

  private choose(rider: Rider, tick: number, memory: Memory, profile: Profile, outlook: Outlook): Input {
    const { opponent: target, pickup, blindAge } = outlook
    const expert = profile.range === Infinity
    const pace = rider.speed < this.minimumSpeed + 5 ? 1 : blindAge === undefined ? profile.pace : .35
    const closeToBarrier = this.clearance(rider) < SOLID_BUFFER
    const exitCut = !!target && target.pressure > .35 && target.distance < 35
    const plans: Plan[] = TURNS.map(steer => ({ steer, pace, brake: 0, exitCut }))
    if (pickup) plans.push({ steer: this.launchSteer(rider, pickup), pace: 1, brake: 0, launch: true })
    if (expert && target) {
      plans.push({ steer: this.interceptSteer(rider, target), pace: 1, brake: 0, followAim: true, exitCut })
    }
    if (rider.grounded && rider.speed > this.minimumSpeed + 6) {
      for (const steer of TIGHT_TURNS) {
        const easeOff = closeToBarrier && Math.abs(steer) < 1
        plans.push({ steer, pace: easeOff ? .5 : pace, brake: easeOff ? .24 : .62, exitCut })
      }
      plans.push({ steer: 0, pace, brake: .48 }, { steer: 0, pace: .32, brake: 0 })
    }
    let best = this.evaluate(rider, plans[0], memory, profile, outlook, tick)
    for (let i = 1; i < plans.length; i++) {
      const trial = this.evaluate(rider, plans[i], memory, profile, outlook, tick)
      if (trial.score > best.score) best = trial
    }
    if (rider.grounded && expert && (best.safeSteps < profile.steps || best.trapped || best.crossing > .32)) {
      // A constant turn may have no solution in a narrow passage. Try an
      // early apex, then straighten or countersteer through the opening.
      for (const steer of [-1, 1]) for (const unwind of [0, -steer]) {
        const trial = this.evaluate(rider, { steer, pace: 1, brake: rider.speed > 23 ? .8 : 0, unwind }, memory, profile, outlook, tick)
        if (trial.score > best.score) best = trial
      }
    }
    if (best.safeSteps < profile.steps && rider.grounded && rider.speed > this.minimumSpeed + 8) {
      for (const steer of [-1, 1]) {
        const trial = this.evaluate(rider, { steer, pace, brake: 1 }, memory, profile, outlook, tick)
        if (trial.score > best.score) best = trial
      }
    }
    const chaseBoost = expert && !!target && target.distance > 18 && target.distance < 85
    const escaping = blindAge !== undefined && outlook.zone && rider.out > 0
      && (rider.x - this.arena.center.x) * rider.vx + (rider.z - this.arena.center.z) * rider.vz < 0
    if ((rider.skill?.held === 'jump' && rider.grounded && (best.safeSteps < profile.steps || best.crossing > .34))
        || (rider.skill?.held === 'boost' && rider.grounded && (best.safeSteps < profile.steps || escaping
          || (blindAge !== undefined && best.crossing > .34) || (target?.pressure ?? 0) > .2 || chaseBoost))) {
      for (const steer of new Set([best.input.steer, 0, -1, 1])) {
        const trial = this.evaluate(rider, { steer, pace: 1, brake: 0, ability: 'activate:' + tick }, memory, profile, outlook, tick)
        if (blindAge !== undefined && (trial.safeSteps < profile.steps || trial.trapped || trial.crossing > .34)) continue
        if (trial.score > best.score + 2) best = trial
      }
    }
    if (rider.skill?.held === 'flash') {
      // A return flash is only worth risking while the last known heading is fresh.
      const release = blindAge === undefined
        ? target && this.flashOpportunity(rider, target.rider, tick, outlook.probe, expert)
        : blindAge < .7 && outlook.lanes.some(({ other }) => other.team !== rider.team &&
          this.flashOpportunity(rider, { ...other, x: other.x + other.vx * blindAge,
            z: other.z + other.vz * blindAge, y: other.y + other.vy * blindAge }, tick, outlook.probe, true))
      if (release) {
        best.input = { ...best.input, seq: tick, ability: 'activate:' + tick }
      }
    }
    memory.input = best.input
    return memory.input
  }

  private flashOpportunity(rider: Rider, enemy: Rider, tick: number, probe: WallSensor, expert: boolean) {
    const range = Math.hypot(enemy.x - rider.x, enemy.y - rider.y, enemy.z - rider.z)
    if (range > FLASH.maxDistance || (range >= FLASH.near && !this.sees(enemy, rider))) return false
    if (!expert) return true
    if (enemy.protectedUntil > tick + TICK_HZ) return false
    if (range < Math.max(14, enemy.speed * .9) || this.pressure(enemy) > .5) return true
    // Time the flash for the last chance to dodge a wall on the enemy's line.
    let from = enemy
    for (let i = 1; i <= 4; i++) {
      const t = i * .25
      const to = { ...enemy, x: enemy.x + enemy.vx * t, z: enemy.z + enemy.vz * t,
        y: enemy.y + enemy.vy * t - (enemy.grounded ? 0 : P.gravity * t * t * .5) }
      if (probe([from, to], tick + t * TICK_HZ, false).hit >= 0) return true
      from = to
    }
    return false
  }

  private pickupRoute(rider: Rider, target: Target | undefined, profile: Profile, zone?: SafeZone) {
    if (!rider.grounded || rider.skill?.held || profile === PROFILES[0]) return
    for (const route of this.routes) {
      const { point, slot, ramp } = route
      if (!slot.ball || rider.vz * ramp.direction < rider.speed * .32) continue
      const run = (point.z - rider.z) * ramp.direction
      if (run < 6 || run > 79 || Math.abs(point.x - rider.x) > run * .6) continue
      if (target && target.distance < run * .85 && run > 28) continue
      if (zone && Math.hypot(point.x - this.arena.center.x, point.z - this.arena.center.z) > zone.ring - 4) continue
      return route
    }
  }

  private launchSteer(rider: Rider, { point, ramp }: PickupRoute) {
    // Line up before leaving the ramp. Turning in the air only changes yaw.
    const run = Math.max(6, (point.z - rider.z) * ramp.direction - 14)
    return clamp(angleDifference(rider.yaw, Math.atan2(point.x - rider.x, ramp.direction * run)) * 2.7, -1, 1)
  }

  // Estimate future walls from visible motion only. Crossing in front is an
  // attack, crossing behind can be fatal even when there is no wall yet.
  private lanes(rider: Rider, riders: readonly Rider[], memory: Memory, tick: number, profile: Profile) {
    const lanes: Lane[] = []
    if (profile === PROFILES[0]) return lanes
    for (const other of riders) {
      if (other === rider || !other.alive || (!this.rules.friendlyFire && other.team === rider.team)
          || other.protectedUntil > tick + profile.steps * BOT_STEP_TICKS) continue
      const speed = Math.hypot(other.vx, other.vz)
      if (speed < 3 || (other.x - rider.x) ** 2 + (other.z - rider.z) ** 2 > ((speed + rider.speed + 10) * profile.steps * DT) ** 2) continue
      const seen = memory.seen.get(other.id)
      const elapsed = seen ? (tick - seen.tick) / TICK_HZ : 0
      const turn = profile === PROFILES[2] && seen && elapsed > 0 && elapsed < .25 && other.grounded
        ? clamp(angleDifference(seen.yaw, other.yaw) / elapsed, -1.8, 1.8) : 0
      memory.seen.set(other.id, { yaw: other.yaw, tick })
      lanes.push({ other, fx: other.vx / speed, fz: other.vz / speed, speed, turn,
        starts: Math.max(0, (other.protectedUntil - tick) / TICK_HZ) })
    }
    return lanes
  }

  private crossingRisk(next: Rider, lanes: Lane[], seconds: number, age = 0) {
    if (seconds >= 1) return 0
    const horizon = seconds + age
    let risk = 0
    for (const { other, fx, fz, speed, turn, starts } of lanes) {
      const dx = next.x - other.x, dz = next.z - other.z
      const along = dx * fx + dz * fz
      const arrival = (along - P.trailAnchor.z) / speed
      if (arrival < starts || arrival > horizon + .04 || horizon - arrival >= this.rules.trailTime) continue
      const drift = turn * Math.max(0, along) * arrival * .45
      const lateral = Math.abs(dx * fz - dz * fx - drift)
      const width = 1.25 + arrival * 2
      if (lateral >= width) continue
      if (!next.grounded || !other.grounded || !this.arena.bowlDepth) {
        const y = other.y + other.vy * arrival - (other.grounded ? 0 : .5 * P.gravity * arrival ** 2)
        if (Math.abs(next.y - y) > P.wallHeight + .55) continue
      }
      const confidence = 1 - .55 * arrival
      risk = Math.max(risk, confidence * Math.min(1, (width - lateral) / (width - .7)))
    }
    return risk * Math.min(1, (1 - seconds) * 5)
  }

  private opponent(rider: Rider, riders: readonly Rider[], tick: number, profile: Profile, previous?: string): Target | undefined {
    let opponent: Rider | undefined
    let distance = 0
    let best = Infinity
    const forwardX = Math.sin(rider.yaw), forwardZ = Math.cos(rider.yaw)
    for (const other of riders) {
      if (!other.alive || other.team === rider.team) continue
      const dx = other.x - rider.x, dz = other.z - rider.z
      const gap = Math.hypot(dx, dz)
      if (gap > profile.range || other.protectedUntil > tick + (1.5 + gap / 34) * TICK_HZ) continue
      const ahead = forwardX * dx + forwardZ * dz
      const score = (gap * gap + Math.max(0, -ahead) * (profile.range === Infinity ? 8 : 14)) * (other.id === previous ? .82 : 1)
      if (score < best) { best = score; distance = gap; opponent = other }
    }
    if (!opponent) return
    const expert = profile.range === Infinity
    const lead = expert ? 1 + clamp((distance - 40) / 56, 0, 1.1) : .85
    const pressure = this.pressure(opponent)
    let aimX = opponent.x + opponent.vx * lead
    let aimZ = opponent.z + opponent.vz * lead
    if (expert && opponent.speed > this.minimumSpeed && pressure < .8) {
      const forwardX = opponent.vx / opponent.speed, forwardZ = opponent.vz / opponent.speed
      const dx = rider.x - opponent.x, dz = rider.z - opponent.z
      const lateral = dx * forwardZ - dz * forwardX
      const behind = -(dx * forwardX + dz * forwardZ)
      if (behind > 10 && Math.abs(lateral) < 14) {
        // Pass alongside the rival's wake before turning across their forward line.
        const flank = clamp(behind * .33, 6, 10)
        const leftRoom = this.arena.half - Math.max(Math.abs(aimX - forwardZ * flank), Math.abs(aimZ + forwardX * flank))
        const rightRoom = this.arena.half - Math.max(Math.abs(aimX + forwardZ * flank), Math.abs(aimZ - forwardX * flank))
        const side = Math.abs(lateral) > 2 && Math.min(leftRoom, rightRoom) > SOLID_BUFFER
          ? Math.sign(lateral) : rightRoom >= leftRoom ? 1 : -1
        aimX += forwardZ * side * flank
        aimZ -= forwardX * side * flank
      }
    }
    return { rider: opponent, distance, pressure, aimX, aimZ }
  }

  private interceptSteer(rider: Rider, target: Target) {
    const bound = this.arena.half - SOLID_BUFFER
    const x = clamp(target.aimX, -bound, bound) - rider.x
    const z = clamp(target.aimZ, -bound, bound) - rider.z
    return clamp(angleDifference(rider.yaw, Math.atan2(x, z)) * 1.45, -1, 1)
  }

  private clearance(rider: Rider, seconds = 0) {
    const x = rider.x + rider.vx * seconds, z = rider.z + rider.vz * seconds
    let gap = this.arena.half - (this.arena.bowlDepth ? Math.hypot(x, z) : Math.max(Math.abs(x), Math.abs(z)))
    for (const block of this.arena.obstacles) {
      if (rider.y - P.halfHeight >= block.h) continue
      const dx = Math.abs(x - block.x) - block.w / 2
      const dz = Math.abs(z - block.z) - block.d / 2
      const distance = dx > 0 && dz > 0 ? Math.hypot(dx, dz) : Math.max(dx, dz)
      gap = Math.min(gap, distance)
    }
    return gap
  }

  private pressure(target: Rider) {
    const proximity = Math.min(this.clearance(target), this.clearance(target, .55))
    return clamp((8 - proximity) / 7, 0, 1)
  }

  // A safe arc can still end in a pocket. Test short escape lanes beyond
  // the planned turn before committing to a cut or braking into a gap.
  private trapped(rider: Rider, tick: number, { zone, probe }: Outlook) {
    if (!rider.grounded) return false
    const reach = clamp(rider.speed * .55, 6, 17)
    const spread = .5 / (1 + rider.speed / 45 + Math.max(0, rider.speed - 28) * .11)
    const end = { ...rider }
    for (const offset of [0, spread, -spread]) {
      end.x = rider.x + Math.sin(rider.yaw + offset) * reach
      end.z = rider.z + Math.cos(rider.yaw + offset) * reach
      if (this.clearance(end) < 1.4) continue
      if (zone && zone.outsideTicks <= TICK_HZ
          && Math.hypot(end.x - this.arena.center.x, end.z - this.arena.center.z) > zone.ring) continue
      end.y = rampSurface(this.arena, end.x, end.z).y + P.halfHeight
      if (probe([rider, end], tick + Math.round(TICK_HZ * .55), false).hit < 0) return false
    }
    return true
  }

  private cutoff(previous: Rider, next: Rider, target: Rider, fromTime: number, pressure: number, tick: number) {
    const dx = next.x - previous.x, dz = next.z - previous.z
    const cross = dx * target.vz - dz * target.vx
    const spanSquared = dx * dx + dz * dz
    const speedSquared = target.vx * target.vx + target.vz * target.vz
    if (cross * cross < spanSquared * speedSquared * .025 || Math.abs(cross) < .12) return 0
    const x = target.x - previous.x, z = target.z - previous.z
    const along = clamp((x * target.vz - z * target.vx) / cross, 0, 1)
    const laneX = dx * along - x, laneZ = dz * along - z
    const miss = laneX * target.vz - laneZ * target.vx
    if (miss * miss > (P.radius + P.wallThickness / 2) ** 2 * speedSquared) return 0
    const arrival = (laneX * target.vx + laneZ * target.vz) / speedSquared
    if (arrival < fromTime + along * DT + .105 || arrival > 1.9
        || tick + arrival * TICK_HZ < target.protectedUntil) return 0
    const height = previous.y + (next.y - previous.y) * along
    if (Math.abs(height - target.y) > P.wallHeight) return 0
    // Leave a wall across the opponent's path early enough to get clear of the crossing.
    return 12 + pressure * 8 + (1.9 - arrival) * 5
  }

  private evaluate(rider: Rider, plan: Plan, memory: Memory, profile: Profile, outlook: Outlook, tick: number): Evaluation {
    const { opponent, zone, lanes, pickup } = outlook
    const target = opponent?.rider
    const pressure = opponent?.pressure ?? 0
    const expert = profile.range === Infinity
    const speedFloor = Math.max(this.minimumSpeed + 3.2, 9)
    const brake = rider.speed > speedFloor + 1.2 ? plan.brake : 0
    const input = { ...NEUTRAL, steer: plan.steer, throttle: brake ? 0 : plan.pace, brake,
      ...(plan.ability ? { seq: tick, ability: plan.ability } : {}) }
    const path = [rider]
    let sample = rider
    let safeSteps = profile.steps
    let cutoff = 0
    let nearRider = 0
    let crossing = 0
    let collects = false
    let borderPenalty = 0
    let wallPenalty = 0
    let followingOwn = 0
    let outside = rider.out
    let progress = 0
    let hardContact = false
    const brakingInput = { ...input, ability: undefined }
    const cruiseInput = { ...NEUTRAL, steer: plan.steer, throttle: plan.pace }
    const recoveryInput = { ...NEUTRAL }
    const interior = this.arena.half - SOLID_BUFFER
    for (let step = 0; step < profile.steps; step++) {
      const seconds = (step + 1) * DT
      const futureTick = tick - 1 + (step + 1) * BOT_STEP_TICKS
      let controls = step === 0 ? input : step < 10 && sample.speed > speedFloor + 1.2 ? brakingInput : cruiseInput
      if (plan.unwind !== undefined && step >= 12) cruiseInput.steer = plan.unwind
      if (step > 0 && plan.followAim && opponent) cruiseInput.steer = this.interceptSteer(sample, opponent)
      if (step > 0 && plan.launch && pickup) {
        cruiseInput.steer = sample.grounded ? this.launchSteer(sample, pickup) : 0
        controls = cruiseInput
      }
      if (plan.exitCut && cutoff && target) {
        // After closing the lane, arc back inside instead of holding the entry steering.
        const x = clamp(sample.x, -interior, interior) - sample.x + target.vx * .25
        const z = clamp(sample.z, -interior, interior) - sample.z + target.vz * .25
        recoveryInput.steer = clamp(angleDifference(sample.yaw, Math.atan2(x, z)) * 2.2, -1, 1)
        recoveryInput.brake = sample.speed > speedFloor + 2 ? .8 : 0
        recoveryInput.throttle = recoveryInput.brake ? 0 : plan.pace
        controls = recoveryInput
      }
      const next = drive(sample, controls, this.arena, DT, this.minimumSpeed)
      const protectedNow = futureTick < next.protectedUntil
      const travel = Math.hypot(next.x - sample.x, next.z - sample.z)
      const impact = sample.speed > 8 && (travel < sample.speed * DT * .55 || sample.speed - next.speed > 2.75
        || sample.vx * next.vx + sample.vz * next.vz < 0)
      const stalled = !protectedNow && next.speed < this.minimumSpeed
      if (pickup && !next.grounded && skillBallHit(sample, next, pickup.point) !== undefined) collects = true
      if (!protectedNow && lanes.length && (expert || seconds <= .55)) {
        crossing = Math.max(crossing, this.crossingRisk(next, lanes, seconds, outlook.blindAge))
      }
      if (zone) {
        const distance = Math.hypot(next.x - this.arena.center.x, next.z - this.arena.center.z)
        const radius = Math.max(0, zone.ring - seconds * zone.closing)
        if (seconds >= zone.suddenIn && seconds - DT < zone.suddenIn) outside = 0
        outside = radius <= 0 || distance > radius ? outside + BOT_STEP_TICKS : 0
        const urgent = zone.suddenIn < 3 || zone.outsideTicks <= TICK_HZ
        borderPenalty = Math.max(borderPenalty, Math.max(0, distance - radius + (urgent ? 6 : 3)) * (urgent ? 3.2 : 1.45))
      }
      const expiredOutside = zone !== undefined && outside >= (seconds >= zone.suddenIn
        ? SUDDEN_DEATH_OUTSIDE_TIME * TICK_HZ : zone.outsideTicks)
      path.push(next)
      if (path.length > WALL_PROBE_STEPS || step === profile.steps - 1 || impact || stalled || expiredOutside) {
        const checkSpace = (step + 1) % (WALL_PROBE_STEPS * 2) === 0 || step === profile.steps - 1
        const { hit, close, ownParallel } = outlook.probe(path, futureTick, checkSpace)
        if (hit !== -1 || impact || stalled || expiredOutside) {
          safeSteps = hit === -1 ? step : step - (path.length - 1 - hit)
          hardContact = hit === -1 && impact && !stalled && !expiredOutside
          break
        }
        const barrierGap = Math.max(0, SOLID_BUFFER - this.clearance(next))
        wallPenalty += barrierGap ** 2 * .05 + (close ? 2.1 : 0)
        if (ownParallel) followingOwn++
        path[0] = next
        path.length = 1
      }
      if (target) {
        const gap = Math.hypot(next.x - target.x - target.vx * seconds, next.z - target.z - target.vz * seconds)
        nearRider = Math.max(nearRider, Math.max(0, 3 - gap) * 4)
        if (!protectedNow && gap < 36) {
          cutoff = Math.max(cutoff, this.cutoff(sample, next, target, seconds - DT, pressure, tick))
        }
      }
      progress += travel
      sample = next
    }

    const displacement = Math.hypot(sample.x - rider.x, sample.z - rider.z)
    const { visits } = memory
    const last = visits[visits.length - 1]
    const recentTurn = last.yaw - visits[0].yaw + angleDifference(last.yaw, rider.yaw)
    const repeatedTurn = Math.sign(plan.steer) === Math.sign(recentTurn) ? Math.max(0, Math.abs(recentTurn) - 1.25) : 0
    let revisiting = 0
    for (const visited of visits) {
      if (tick - visited.tick < TICK_HZ * .75) break
      revisiting = Math.max(revisiting, (expert ? 7 : 5) - Math.hypot(sample.x - visited.x, sample.z - visited.z))
    }
    const penalty = safeSteps < profile.steps ? (hardContact ? 43 : 110) + (profile.steps - safeSteps) * 4 : 0
    const endBarrierGap = Math.max(0, SOLID_BUFFER - this.clearance(sample))
    let pursuit = 0
    let cuttingAcross = cutoff > 0 && !penalty
    if (target && opponent) {
      const x = opponent.aimX, z = opponent.aimZ
      if (!penalty && pressure > .35 && target.speed > this.minimumSpeed) {
        const laneGap = (point: Rider) => Math.abs((point.x - target.x) * target.vz - (point.z - target.z) * target.vx) / target.speed
        const startGap = laneGap(rider)
        const endGap = laneGap(sample)
        // Allow an approach across the lane, while keeping the full penalty for following it.
        cuttingAcross ||= endGap < 4.5 && startGap - endGap > Math.min(3, startGap * .65)
          && Math.hypot(x - sample.x, z - sample.z) < 15
      }
      const goalX = cuttingAcross ? x : clamp(x, -interior, interior)
      const goalZ = cuttingAcross ? z : clamp(z, -interior, interior)
      const attackGap = Math.hypot(goalX - sample.x, goalZ - sample.z)
      const search = clamp((opponent.distance - 36) / 35, 0, 1)
      const openAttack = expert ? .12 * (1 - pressure) : 0
      pursuit = -attackGap * (profile.pursuit + profile.turnTo * .043 * search + openAttack + (cuttingAcross ? pressure * .1 : 0))
      if (!penalty && search > 0 && profile.turnTo && attackGap > 12) {
        const initialBearing = Math.atan2(goalX - rider.x, goalZ - rider.z)
        const finalBearing = Math.atan2(goalX - sample.x, goalZ - sample.z)
        // When a rival is behind, turning toward the interception can beat a straight sprint.
        const alignment = Math.cos(angleDifference(sample.yaw, finalBearing)) - Math.cos(angleDifference(rider.yaw, initialBearing))
        pursuit += alignment * profile.turnTo * search * clamp((attackGap - 12) / 26, 0, 1)
      }
    }
    const wallRisk = (wallPenalty + endBarrierGap ** 2 * .26) * (cuttingAcross ? profile.edgeRisk : 1)
    const trapped = expert && !penalty && !cuttingAcross && this.trapped(sample, tick + safeSteps * BOT_STEP_TICKS, outlook)
    if (zone && (zone.closing || zone.outsideTicks <= TICK_HZ || zone.suddenIn < 4 || rider.out)) {
      // Keep enough room to turn back in at the end of the prediction.
      const dx = sample.x - this.arena.center.x, dz = sample.z - this.arena.center.z
      const radius = Math.hypot(dx, dz)
      const outward = (sample.vx * dx + sample.vz * dz) / Math.max(1, radius)
      const gap = zone.ring - radius - zone.closing * (safeSteps * DT + .55)
      const stoppingRoom = Math.max(0, outward) * (expert ? .6 : .45)
      borderPenalty += Math.max(0, stoppingRoom - gap + 2) * (expert ? 2.4 : 1.6)
      if (expert && zone.outsideTicks <= TICK_HZ) {
        const turnRadius = sample.speed / steeringRate(sample.speed)
        borderPenalty += Math.max(0, turnRadius * 1.28 - zone.ring + 4) * 1.5
      }
    }
    let pickupBonus = 0
    if (pickup && !penalty) {
      const { point, ramp } = pickup
      const run = (point.z - sample.z) * ramp.direction
      const miss = Math.abs(point.x - sample.x - sample.vx * clamp(run / Math.max(1, Math.abs(sample.vz)), 0, .6))
      if (collects) pickupBonus = 38
      else if (run > 6 && sample.vz * ramp.direction > 0) {
        pickupBonus = Math.max(0, 18 - miss * 1.2 - run * .12) + sample.vz * ramp.direction * .18
      }
    }
    const cutWeight = profile.cut * (expert ? 1 + .55 * (1 - pressure) : 1)
    const followingPenalty = expert ? followingOwn * (cutoff > 0 && !penalty ? 2 : 7) : 0
    const score = displacement * .41 + progress * .08 + sample.speed * .21 + pursuit + cutWeight * cutoff + pickupBonus
      - penalty - borderPenalty - nearRider - repeatedTurn * Math.abs(plan.steer) * (expert ? 5.2 : 3.4) - revisiting * 3
      - wallRisk - (trapped ? 16 : 0) - followingPenalty - crossing * (expert ? 93 : 32)
      - Math.abs(plan.steer) * .55 - Math.abs(plan.steer - memory.input.steer) * (penalty ? .45 : 1.2)
    return { input, score, safeSteps, crossing, trapped }
  }
}
