import { PHYSICS as P, TICK_HZ } from '../config/defaults.ts'
import type { Arena } from './maps.ts'
import { clamp, drive } from './physics.ts'
import { NEUTRAL } from './protocol.ts'
import type { Input, Rider } from './protocol.ts'

const PATH_HZ = 30
const DT = 1 / PATH_HZ
export const BOT_STEP_TICKS = TICK_HZ / PATH_HZ
const WALL_PROBE_STEPS = 5
const HISTORY_STEP = Math.round(TICK_HZ * .17)
const SOLID_BUFFER = 8
const TURNS = [0, -.26, .26, -.59, .59, -1, 1]
const TIGHT_TURNS = [-1, 1, -.62, .62]
const PROFILES = [
  { decisionTicks: 32, steps: 26, pace: .74, attack: .48 },
  { decisionTicks: 22, steps: 32, pace: .88, attack: .76 },
  { decisionTicks: 15, steps: 37, pace: .96, attack: 1 },
]

type Visit = { x: number; z: number; yaw: number; tick: number }
type Memory = { input: Input; visits: Visit[]; target?: string }
type Plan = { steer: number; pace: number; brake: number; ability?: string; exitCut?: boolean }
type Evaluation = { input: Input; score: number; safeSteps: number }
export type WallProbe = { hit: number; close: boolean }
function angleDifference(from: number, to: number) {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from))
}

export class BotDrivers {
  private readonly memory = new Map<string, Memory>()
  private readonly arena: Arena
  private readonly minimumSpeed: number
  private readonly outsideTime: number
  private readonly probeWalls: (path: Rider[], endTick: number, checkSpace: boolean) => WallProbe
  constructor(arena: Arena, minimumSpeed: number, outsideTime: number, probeWalls: (path: Rider[], endTick: number, checkSpace: boolean) => WallProbe) {
    this.arena = arena
    this.minimumSpeed = minimumSpeed
    this.outsideTime = outsideTime
    this.probeWalls = probeWalls
  }
  reset(id: string) { this.memory.delete(id) }

  input(rider: Rider, riders: readonly Rider[], tick: number, ring?: number): Input {
    let memory = this.memory.get(rider.id)
    if (!memory) {
      memory = { input: { ...NEUTRAL, throttle: 1 }, visits: [] }
      this.memory.set(rider.id, memory)
    }
    const profile = PROFILES[clamp((rider.bot ?? 1) - 1, 0, PROFILES.length - 1)]
    if ((tick + riders.indexOf(rider)) % profile.decisionTicks !== 0 && memory.visits.length) return memory.input
    const { visits } = memory
    if (!visits.length || tick - visits[visits.length - 1].tick >= HISTORY_STEP) {
      const last = visits.at(-1)
      const yaw = last ? last.yaw + angleDifference(last.yaw, rider.yaw) : rider.yaw
      visits.push({ x: rider.x, z: rider.z, yaw, tick })
      if (visits.length > 19) visits.shift()
    }
    const threat = this.opponent(rider, riders, memory.target)
    memory.target = threat?.id
    const pressure = threat ? this.pressure(threat) : 0
    const pace = rider.speed < this.minimumSpeed + 5 ? 1 : profile.pace
    const closeToBarrier = this.clearance(rider) < SOLID_BUFFER
    const exitCut = !!threat && pressure > .35 && Math.hypot(threat.x - rider.x, threat.z - rider.z) < 35
    const plans: Plan[] = TURNS.map(steer => ({ steer, pace, brake: 0, exitCut }))
    if (rider.grounded && rider.speed > this.minimumSpeed + 6) {
      for (const steer of TIGHT_TURNS) {
        const easeOff = closeToBarrier && Math.abs(steer) < 1
        plans.push({ steer, pace: easeOff ? .5 : pace, brake: easeOff ? .24 : .62, exitCut })
      }
      plans.push({ steer: 0, pace, brake: .48 }, { steer: 0, pace: .32, brake: 0 })
    }
    let best = this.evaluate(rider, plans[0], memory, profile, threat, pressure, tick, ring)
    for (let i = 1; i < plans.length; i++) {
      const trial = this.evaluate(rider, plans[i], memory, profile, threat, pressure, tick, ring)
      if (trial.score > best.score) best = trial
    }
    if (best.safeSteps < profile.steps && rider.grounded && rider.speed > this.minimumSpeed + 8) {
      for (const steer of [-1, 1]) {
        const trial = this.evaluate(rider, { steer, pace, brake: 1 }, memory, profile, threat, pressure, tick, ring)
        if (trial.score > best.score) best = trial
      }
    }
    if ((rider.skill?.held === 'jump' && rider.grounded && best.safeSteps < profile.steps)
        || (rider.skill?.held === 'boost' && (best.safeSteps < profile.steps || pressure > .2))) {
      for (const steer of new Set([best.input.steer, 0, -1, 1])) {
        const trial = this.evaluate(rider, { steer, pace: 1, brake: 0, ability: 'activate:' + tick }, memory, profile, threat, pressure, tick, ring)
        if (trial.score > best.score + 2) best = trial
      }
    }
    memory.input = best.input
    return memory.input
  }

  private opponent(rider: Rider, riders: readonly Rider[], previous?: string) {
    let target: Rider | undefined
    let best = 58 ** 2
    const forwardX = Math.sin(rider.yaw), forwardZ = Math.cos(rider.yaw)
    for (const other of riders) {
      if (!other.alive || other.team === rider.team) continue
      const dx = other.x - rider.x, dz = other.z - rider.z
      const ahead = forwardX * dx + forwardZ * dz
      const score = (dx * dx + dz * dz + Math.max(0, -ahead) * 14) * (other.id === previous ? .82 : 1)
      if (score < best) { best = score; target = other }
    }
    return target
  }

  private clearance(rider: Rider, seconds = 0) {
    const x = rider.x + rider.vx * seconds, z = rider.z + rider.vz * seconds
    let gap = this.arena.half - Math.max(Math.abs(x), Math.abs(z))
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

  private evaluate(rider: Rider, plan: Plan, memory: Memory, profile: typeof PROFILES[number], target: Rider | undefined,
    pressure: number, tick: number, ring: number | undefined): Evaluation {
    const speedFloor = Math.max(this.minimumSpeed + 3.2, 9)
    const brake = rider.speed > speedFloor + 1.2 ? plan.brake : 0
    const input = { ...NEUTRAL, steer: plan.steer, throttle: brake ? 0 : plan.pace, brake,
      ...(plan.ability ? { seq: tick, ability: plan.ability } : {}) }
    const path = [rider]
    let sample = rider
    let safeSteps = profile.steps
    let cutoff = 0
    let nearRider = 0
    let borderPenalty = 0
    let wallPenalty = 0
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
      if (ring !== undefined && ring > 0) {
        const distance = Math.hypot(next.x - this.arena.center.x, next.z - this.arena.center.z)
        outside = distance > ring ? outside + BOT_STEP_TICKS : 0
        borderPenalty += Math.max(0, distance - ring + 3) * .08
      }
      const expiredOutside = ring !== undefined && ring > 0 && outside >= this.outsideTime * TICK_HZ
      path.push(next)
      if (path.length > WALL_PROBE_STEPS || step === profile.steps - 1 || impact || stalled || expiredOutside) {
        const checkSpace = (step + 1) % (WALL_PROBE_STEPS * 2) === 0 || step === profile.steps - 1
        const { hit, close } = this.probeWalls(path, futureTick, checkSpace)
        if (hit !== -1 || impact || stalled || expiredOutside) {
          safeSteps = hit === -1 ? step : step - (path.length - 1 - hit)
          hardContact = hit === -1 && impact && !stalled && !expiredOutside
          break
        }
        const barrierGap = Math.max(0, SOLID_BUFFER - this.clearance(next))
        wallPenalty += barrierGap ** 2 * .05 + (close ? 2.1 : 0)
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
      revisiting = Math.max(revisiting, 5 - Math.hypot(sample.x - visited.x, sample.z - visited.z))
    }
    const penalty = safeSteps < profile.steps ? (hardContact ? 43 : 110) + (profile.steps - safeSteps) * 4 : 0
    const endBarrierGap = Math.max(0, SOLID_BUFFER - this.clearance(sample))
    let attackGap = 0
    let cuttingAcross = cutoff > 0 && !penalty
    if (target) {
      const x = target.x + target.vx, z = target.z + target.vz
      if (!penalty && pressure > .35 && target.speed > this.minimumSpeed) {
        const laneGap = (point: Rider) => Math.abs((point.x - target.x) * target.vz - (point.z - target.z) * target.vx) / target.speed
        const startGap = laneGap(rider)
        const endGap = laneGap(sample)
        // Allow an approach across the lane, while keeping the full penalty for following it.
        cuttingAcross ||= endGap < 4.5 && startGap - endGap > Math.min(3, startGap * .65)
          && Math.hypot(x - sample.x, z - sample.z) < 15
      }
      attackGap = cuttingAcross ? Math.hypot(x - sample.x, z - sample.z)
        : Math.hypot(clamp(x, -interior, interior) - sample.x, clamp(z, -interior, interior) - sample.z)
    }
    const wallRisk = (wallPenalty + endBarrierGap ** 2 * .26) * (cuttingAcross ? .18 : 1)
    const score = displacement * .41 + progress * .08 + sample.speed * .21 + profile.attack * (cutoff - attackGap * (.29 + (cuttingAcross ? pressure * .1 : 0)))
      - penalty - borderPenalty - nearRider - repeatedTurn * Math.abs(plan.steer) * 3.4 - revisiting * 3
      - wallRisk - Math.abs(plan.steer) * .55 - Math.abs(plan.steer - memory.input.steer) * (penalty ? .45 : 1.2)
    return { input, score, safeSteps }
  }
}
