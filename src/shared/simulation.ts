import { PHYSICS as P, SKILL_BALL, TICK_HZ, readRules } from '../config/defaults.ts'
import { startPowertrain } from './powertrain.ts'
import { arenaById, rampSurface } from './maps.ts'
import type { Arena, PickupSpawn, Point, Spawn } from './maps.ts'
import { clamp, collideVehicles, drive, mix, skillBallHit, wallHit, wallIsAirborneAtHit } from './physics.ts'
import { NEUTRAL } from './protocol.ts'
import type { Elimination, Frame, Input, Rider, Skill, SkillBall, StartData, Trail } from './protocol.ts'
const BOT_PATH_HZ = 60
const BOT_PROBE_STEPS = 4
const BOT_STEP_TICKS = TICK_HZ / BOT_PATH_HZ
const SKILLS = Object.keys(SKILL_BALL.types) as Skill[]

export function circle(arena: Arena, rules: StartData['rules'], seconds: number) {
  if (!rules.shrinking || seconds < rules.shrinkStart) return { ring: arena.ring, stage: 0 }
  const time = seconds - rules.shrinkStart
  if (time < rules.shrinkDuration + rules.shrinkHold) {
    return { ring: mix(arena.ring, arena.target, rules.shrinkDuration ? clamp(time / rules.shrinkDuration, 0, 1) : 1), stage: 1 }
  }
  return { ring: Math.max(0, arena.target - (time - rules.shrinkDuration - rules.shrinkHold) * rules.shrinkSpeed), stage: 2 }
}

class TrailIndex {
  private cells = new Map<string, Set<Trail>>()
  private owners = new Map<string, Set<Trail>>()
  count = 0
  private keys(a: Point, b: Point, margin: number) {
    const result: string[] = []
    for (let x = Math.floor((Math.min(a.x, b.x) - margin) / P.cellSize); x <= Math.floor((Math.max(a.x, b.x) + margin) / P.cellSize); x++) {
      for (let z = Math.floor((Math.min(a.z, b.z) - margin) / P.cellSize); z <= Math.floor((Math.max(a.z, b.z) + margin) / P.cellSize); z++) {
        result.push(x + ':' + z)
      }
    }
    return result
  }
  add(trail: Trail) {
    let owned = this.owners.get(trail.owner)
    if (!owned) this.owners.set(trail.owner, owned = new Set())
    owned.add(trail)
    this.count++
    for (const key of this.keys(trail.a, trail.b, P.wallThickness)) {
      const cell = this.cells.get(key) ?? new Set()
      cell.add(trail)
      this.cells.set(key, cell)
    }
  }
  remove(trail: Trail) {
    const owned = this.owners.get(trail.owner)
    if (!owned?.delete(trail)) return
    if (!owned.size) this.owners.delete(trail.owner)
    this.count--
    for (const key of this.keys(trail.a, trail.b, P.wallThickness)) {
      const cell = this.cells.get(key)
      cell?.delete(trail)
      if (!cell?.size) this.cells.delete(key)
    }
  }
  removeOwner(owner: string) {
    for (const trail of this.owners.get(owner) ?? []) this.remove(trail)
  }
  near(a: Point, b: Point) {
    const result = new Set<Trail>()
    for (const key of this.keys(a, b, P.radius + P.wallThickness)) {
      for (const trail of this.cells.get(key) ?? []) result.add(trail)
    }
    return result
  }
}
export class Match {
  readonly arena: Arena
  readonly rules: StartData['rules']
  private readonly minimumSpeed: number
  private suddenDeath = false
  riders: Rider[] = []
  tick = 0
  round = 1
  phase: Frame['phase'] = 'countdown'
  phaseEnd = P.countdown * TICK_HZ
  startedAt = 0
  winner: number | null = null
  scores: Record<number, number> = {}
  private readonly inputs = new Map<string, Input>()
  private readonly withdrawn = new Set<string>()
  private afk = new Set<string>()
  private trails: Trail[] = []
  private oldest = 0
  private index = new TrailIndex()
  private removedOwners = new Map<string, number>()
  private eliminatedOwners = new Set<string>()
  private anchors = new Map<string, Point>()
  private recent = new Map<string, Trail[]>()
  private events: Elimination[] = []
  private trailId = 0
  private expiredId = 0
  private eventId = 0
  private botInputs = new Map<string, Input>()
  private readonly skillSpawns: { spawn: PickupSpawn; refreshAt: number; ball?: SkillBall }[]

  constructor(data: StartData) {
    this.arena = arenaById(data.arena)
    this.rules = readRules(data.rules)
    this.minimumSpeed = this.rules.minimumSpeed / 3.6
    this.skillSpawns = (this.arena.pickupSpawns ?? []).filter(spawn => spawn.pool === 'skills').map(spawn => ({ spawn, refreshAt: 0 }))
    this.riders = data.drivers.map((driver, i) => this.spawn({
      ...driver, x: 0, y: 0, z: 0, yaw: 0, vx: 0, vz: 0, vy: 0, speed: 0, grounded: true,
      lives: this.rules.lives, alive: true, out: 0, protectedUntil: 0, respawnAt: 0,
      ack: 0, kills: 0,
    }, this.arena.spawns[i], this.phaseEnd))
    for (const rider of this.riders) this.scores[rider.team] = 0
  }
  input(id: string, value: Input) {
    if (this.afk.has(id)) return
    if (![value?.steer, value?.throttle, value?.brake].every(Number.isFinite) || !Number.isSafeInteger(value?.seq)) return
    if (value.seq < (this.inputs.get(id)?.seq ?? 0)) return
    this.inputs.set(id, { steer: clamp(value.steer, -1, 1), throttle: clamp(value.throttle, 0, 1),
      brake: clamp(value.brake, 0, 1), auto: value.auto === true, seq: value.seq,
      ...(typeof value.ability === 'string' ? { ability: value.ability } : {}) })
  }
  setConnected(id: string, connected: boolean) {
    const rider = this.riders.find(person => person.id === id)
    if (!rider) return
    if (connected) this.afk.delete(id)
    else this.afk.add(id)
    // Discard the previous connection's controls. Resume from the last simulated input.
    this.inputs.set(id, { ...NEUTRAL, seq: rider.ack })
  }
  withdraw(id: string) {
    this.withdrawn.add(id)
    const rider = this.riders.find(person => person.id === id)
    if (!rider) return
    if (rider.alive && this.phase !== 'break') this.eliminate(rider, 'disconnect')
    this.clearEliminatedTrails()
    rider.alive = false
    rider.lives = 0
  }
  private spawn(rider: Rider, point: Spawn, startsAt: number): Rider {
    this.botInputs.delete(rider.id)
    const stationaryStart = startsAt > this.tick
    const speed = stationaryStart ? 0 : P.spawnSpeed
    const protection = stationaryStart ? Math.max(P.launchProtection, this.rules.spawnProtection) : this.rules.spawnProtection
    return { ...rider, ...point, y: rampSurface(this.arena, point.x, point.z).y + P.halfHeight,
      vx: Math.sin(point.yaw) * speed, vz: Math.cos(point.yaw) * speed, vy: 0, speed, grounded: true, powertrain: startPowertrain(speed),
      alive: true, out: 0, protectedUntil: startsAt + protection * TICK_HZ, skill: undefined }
  }
  private spawnPoint(index: number, ring: number) {
    const { spawns, center } = this.arena
    const bonus: Spawn[] = Array.from({ length: 24 }, (_, i) => {
      const angle = i * Math.PI * 2 / 24
      const d = Math.min(Math.max(ring * .73, 0), this.arena.half * .8)
      return { x: center.x + Math.sin(angle) * d, z: center.z + Math.cos(angle) * d, yaw: angle + Math.PI / 2 }
    })
    const rotated = spawns.map((_, i) => spawns[(i + index) % spawns.length])
    const candidates = [...rotated, ...bonus]
    const legal = (point: Spawn) => {
      if (Math.max(Math.abs(point.x), Math.abs(point.z)) >= this.arena.half - 2) return false
      if (this.arena.obstacles.some(o => Math.abs(point.x - o.x) < o.w / 2 + 1 && Math.abs(point.z - o.z) < o.d / 2 + 1)) return false
      if (this.riders.some(other => other.alive && Math.hypot(other.x - point.x, other.z - point.z) < 5)) return false
      const p = { ...point, y: rampSurface(this.arena, point.x, point.z).y + P.halfHeight }
      return !Array.from(this.index.near(p, p)).some(trail => wallHit(p, p, trail) !== undefined)
    }
    return candidates.find(p => ring > 0 && Math.hypot(p.x - center.x, p.z - center.z) < ring - 1 && legal(p))
      ?? candidates.find(legal)
  }
  private eliminate(rider: Rider, reason: Elimination['reason'], trail?: Trail, previous?: Point) {
    this.eliminatedOwners.add(rider.id)
    rider.alive = false
    rider.skill = undefined
    rider.lives = Math.max(0, rider.lives - 1)
    rider.respawnAt = rider.lives ? this.tick + this.rules.respawnTime * TICK_HZ : 0
    this.anchors.delete(rider.id)
    this.recent.delete(rider.id)
    const killer = trail && trail.owner !== rider.id ? this.riders.find(r => r.id === trail.owner) : undefined
    if (killer) killer.kills++
    this.events.push({ id: ++this.eventId, tick: this.tick, victim: rider.id, killer: killer?.id, reason,
      airborne: killer && trail && previous && wallIsAirborneAtHit(previous, rider, trail, this.arena) ? true : undefined,
      team: rider.team, color: rider.color, position: { x: rider.x, y: rider.y, z: rider.z } })
  }
  private clearEliminatedTrails() {
    for (const owner of this.eliminatedOwners) {
      this.index.removeOwner(owner)
      this.removedOwners.set(owner, this.trailId)
    }
    this.eliminatedOwners.clear()
  }
  private trailPoint(rider: Rider): Point {
    const x = rider.x + Math.sin(rider.yaw) * P.trailAnchor.z
    const z = rider.z + Math.cos(rider.yaw) * P.trailAnchor.z
    return { x, y: Math.max(0, rider.y + P.trailAnchor.y), z }
  }
  private addTrail(rider: Rider, previous: Rider) {
    const b = this.trailPoint(rider)
    const anchor = this.anchors.get(rider.id)
    const a = anchor ?? (previous.alive ? this.trailPoint(previous) : undefined)
    if (!a) { this.anchors.set(rider.id, b); return }
    if (Math.hypot(b.x - a.x, b.z - a.z) < (anchor ? P.trailSpacing : .00001)) return
    const trail = { id: ++this.trailId, owner: rider.id, team: rider.team, color: rider.color, a, b, until: this.tick + this.rules.trailTime * TICK_HZ }
    this.trails.push(trail)
    this.index.add(trail)
    this.anchors.set(rider.id, b)
    const list = this.recent.get(rider.id) ?? []
    list.push(trail)
    while (list.length > 4) list.shift()
    this.recent.set(rider.id, list)
  }
  private lightWall(rider: Rider, old: Point, trails = this.index.near(old, rider), tick = this.tick) {
    let best: Trail | undefined
    let first = Infinity
    for (const trail of trails) {
      if (trail.until <= tick) continue
      if (trail.owner === rider.id) {
        if (this.recent.get(rider.id)?.includes(trail)
          && Math.hypot(old.x - trail.b.x, old.z - trail.b.z) < P.ownClearance) continue
      } else if (trail.team === rider.team && !this.rules.friendlyFire) continue
      const hit = wallHit(old, rider, trail)
      if (hit !== undefined && hit < first) { first = hit; best = trail }
    }
    return best
  }
  private botWallHit(path: Rider[], endTick: number) {
    if (!this.index.count || endTick < path[0].protectedUntil) return -1
    let minX = path[0].x, maxX = minX, minZ = path[0].z, maxZ = minZ
    for (const { x, z } of path) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x)
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z)
    }
    // Share the spatial search, then sweep every segment of the sampled curve.
    const trails = this.index.near({ x: minX, y: 0, z: minZ }, { x: maxX, y: 0, z: maxZ })
    if (!trails.size) return -1
    for (let i = 1; i < path.length; i++) {
      const tick = endTick - (path.length - 1 - i) * BOT_STEP_TICKS
      if (tick >= path[i].protectedUntil && this.lightWall(path[i], path[i - 1], trails, tick)) return i
    }
    return -1
  }
  private bot(r: Rider, ring: number): Input {
    const skill = r.bot ?? 1
    const decisionTicks = Math.max(1, Math.round((12 - skill * 3) * TICK_HZ / BOT_PATH_HZ))
    if ((this.tick + this.riders.indexOf(r)) % decisionTicks !== 0) return this.botInputs.get(r.id) ?? { ...NEUTRAL, throttle: 1 }
    const target = this.riders.filter(p => p.alive && p.team !== r.team)
      .sort((a, b) => Math.hypot(a.x - r.x, a.z - r.z) - Math.hypot(b.x - r.x, b.z - r.z))[0]
    let winner = -Infinity
    let steer = 0
    const steps = Math.round((.45 + skill * .19) * BOT_PATH_HZ)
    const throttle = skill === 1 ? .66 : .93
    const shrinking = this.rules.shrinking && this.phase === 'playing'
    for (const turn of [-1, -.56, -.22, 0, .22, .56, 1]) {
      let sample = r
      let score = -Math.abs(turn) * .7
      const controls = { ...NEUTRAL, steer: turn, throttle }
      const path = [r]
      for (let step = 0; step < steps; step++) {
        const next = drive(sample, controls, this.arena, 1 / BOT_PATH_HZ, this.minimumSpeed)
        const impact = next.speed < sample.speed * .75
        path.push(next)
        if (path.length > BOT_PROBE_STEPS || step === steps - 1 || impact) {
          const hit = this.botWallHit(path, this.tick - 1 + (step + 1) * BOT_STEP_TICKS)
          if (hit !== -1 || impact) {
            const hitStep = hit === -1 ? step : step - (path.length - 1 - hit)
            score -= (1 - hitStep / steps) * 150
            if (hit !== -1) sample = path[hit - 1]
            break
          }
          path[0] = next
          path.length = 1
        }
        if (shrinking) {
          const distance = Math.hypot(next.x - this.arena.center.x, next.z - this.arena.center.z)
          score -= Math.max(0, distance - ring * .87) * .065
        }
        sample = next
      }
      if (target) {
        const towards = Math.hypot(target.x + target.vx * .3 - sample.x, target.z + target.vz * .3 - sample.z)
        score -= Math.abs(towards - (skill > 1 ? 13 : 23)) * (.08 + skill * .025)
      }
      if (score > winner) { winner = score; steer = turn }
    }
    const activate = (r.skill?.held === 'boost' && Math.abs(steer) < .6 && winner > -10)
      || (r.skill?.held === 'jump' && r.grounded && winner < -15)
    const input = { ...NEUTRAL, steer, throttle: winner < -32 ? .16 : throttle,
      ...(activate ? { seq: this.tick, ability: 'activate:' + this.tick } : {}),
      brake: winner < -38 && r.speed > this.minimumSpeed + 11 ? .3 : 0 }
    this.botInputs.set(r.id, input)
    return input
  }
  private updateSkillBalls(old: Rider[]) {
    for (const slot of this.skillSpawns) {
      if (!slot.ball && this.tick >= slot.refreshAt) {
        slot.ball = { id: slot.spawn.id, skill: SKILLS[Math.floor(Math.random() * SKILLS.length)] }
      }
      if (!slot.ball) continue
      let collector: Rider | undefined
      let first = Infinity
      for (const [index, rider] of this.riders.entries()) {
        const previous = old[index]
        if (!rider.alive || !previous.alive || rider.skill?.held || this.afk.has(rider.id) || (rider.grounded && previous.grounded)) continue
        const hit = skillBallHit(previous, rider, slot.spawn.position)
        if (hit !== undefined && hit < first) { first = hit; collector = rider }
      }
      if (!collector) continue
      collector.skill = { ...collector.skill, held: slot.ball.skill }
      slot.ball = undefined
      slot.refreshAt = this.tick + Math.round(SKILL_BALL.respawnSeconds * TICK_HZ)
    }
  }
  step() {
    if (this.phase === 'finished') return
    this.tick++
    if (this.phase === 'countdown') {
      if (this.tick < this.phaseEnd) return
      this.phase = 'playing'
      this.startedAt = this.tick
    }
    if (this.phase === 'break' && this.tick >= this.phaseEnd) {
      if (this.round >= this.rules.rounds) {
        const [first, second] = Object.entries(this.scores).sort((a, b) => b[1] - a[1])
        this.winner = first && first[1] > (second?.[1] ?? -1) ? Number(first[0]) : null
        this.phase = 'finished'
        return
      }
      this.round++
      this.winner = null
      this.suddenDeath = false
      this.phase = 'countdown'
      this.phaseEnd = this.tick + P.countdown * TICK_HZ
      this.riders = this.riders.map((r, i) => this.withdrawn.has(r.id) ? r
        : this.spawn({ ...r, lives: this.rules.lives }, this.arena.spawns[i], this.phaseEnd))
      return
    }
    const freeDrive = this.phase === 'break'
    const ring = freeDrive ? this.arena.ring : circle(this.arena, this.rules, (this.tick - this.startedAt) / TICK_HZ).ring
    const suddenDeath = this.rules.shrinking && !freeDrive && ring <= 0
    const enteringSuddenDeath = suddenDeath && !this.suddenDeath
    this.suddenDeath = suddenDeath
    while (this.trails[this.oldest]?.until <= this.tick) {
      const trail = this.trails[this.oldest++]
      this.index.remove(trail)
      this.expiredId = trail.id
    }
    if (this.oldest > 4096 && this.oldest > this.trails.length / 3) {
      this.trails = this.trails.slice(this.oldest)
      this.oldest = 0
    }
    this.events = this.events.filter(event => this.tick - event.tick < TICK_HZ * 8)
    const old = this.riders
    const moved = old.map(r => {
      if (!r.alive) {
        return r
      }
      const input = r.bot ? this.bot(r, ring) : this.inputs.get(r.id) ?? NEUTRAL
      return drive(r, input, this.arena, 1 / TICK_HZ, this.minimumSpeed)
    })
    this.riders = moved
    if (!freeDrive && (!suddenDeath || enteringSuddenDeath)) {
      for (const [index, rider] of moved.entries()) {
        if (rider.alive || this.withdrawn.has(rider.id) || !rider.lives) continue
        if (!enteringSuddenDeath && rider.respawnAt > this.tick) continue
        // The last respawn cannot wait for a free point when sudden death starts.
        const point = this.spawnPoint(index, ring) ?? (enteringSuddenDeath ? this.arena.spawns[index] : undefined)
        if (point) moved[index] = this.spawn(rider, point, this.tick)
      }
    }
    if (enteringSuddenDeath) {
      for (const rider of moved) {
        rider.lives = 0
        rider.respawnAt = 0
      }
    }
    for (let i = 0; i < this.riders.length; i++) {
      for (let j = i + 1; j < this.riders.length; j++) {
        const a = this.riders[i], b = this.riders[j]
        collideVehicles(a, b)
      }
    }
    if (freeDrive) return
    for (const [i, r] of this.riders.entries()) {
      if (!r.alive) continue
      const previous = old[i]
      const protectedNow = this.tick < r.protectedUntil
      if (previous.alive && !protectedNow) {
        const trail = this.lightWall(r, previous)
        if (trail) { this.eliminate(r, 'trail', trail, previous); continue }
      }
      const isOutside = this.rules.shrinking && (ring <= 0 || Math.hypot(r.x - this.arena.center.x, r.z - this.arena.center.z) > ring)
      r.out = isOutside ? r.out + 1 : 0
      if (r.out >= this.rules.outsideTime * TICK_HZ) { this.eliminate(r, 'outside'); continue }
      if (!protectedNow && r.speed < this.minimumSpeed) this.eliminate(r, 'stall')
    }
    this.clearEliminatedTrails()
    this.updateSkillBalls(old)
    for (const [i, r] of this.riders.entries()) {
      if (!r.alive || this.tick < r.protectedUntil) continue
      this.addTrail(r, old[i])
    }
    const teams = new Set(this.riders.filter(r => r.alive || r.lives > 0).map(r => r.team))
    if (teams.size <= 1) {
      this.winner = teams.values().next().value ?? null
      if (this.winner !== null) this.scores[this.winner]++
      this.phase = 'break'
      for (const slot of this.skillSpawns) { slot.ball = undefined; slot.refreshAt = 0 }
      this.phaseEnd = this.tick + P.roundBreak * TICK_HZ
      this.expiredId = this.trailId
      this.trails = []
      this.oldest = 0
      this.index = new TrailIndex()
      this.removedOwners.clear()
      this.anchors.clear()
      this.recent.clear()
      for (const rider of this.riders) rider.out = 0
    }
  }
  snapshot(afterTrail?: number, afterEvent = 0): Frame {
    const time = this.phase === 'countdown' ? 0 : Math.max(0, (this.tick - this.startedAt) / TICK_HZ)
    const { ring, stage } = this.phase === 'break' ? { ring: this.arena.ring, stage: 0 } : circle(this.arena, this.rules, time)
    const firstId = this.trails[0]?.id ?? this.trailId + 1
    const first = afterTrail === undefined ? this.oldest : Math.max(this.oldest, afterTrail + 1 - firstId)
    return { tick: this.tick, time, round: this.round, phase: this.phase,
      phaseLeft: Math.max(0, (this.phaseEnd - this.tick) / TICK_HZ), ring, ringStage: stage,
      riders: this.riders.map(r => ({ ...r })), scores: { ...this.scores }, winner: this.winner,
      events: afterEvent >= this.eventId ? [] : this.events.filter(event => event.id > afterEvent),
      skillBalls: this.skillSpawns.flatMap(slot => slot.ball ? [slot.ball] : []),
      trails: this.trails.slice(first).filter(trail => trail.id > (this.removedOwners.get(trail.owner) ?? 0)),
      removedThrough: this.expiredId, removedOwners: Object.fromEntries(this.removedOwners),
      trailCursor: this.trailId, activeTrails: this.index.count, full: afterTrail === undefined }
  }
}

