import { FLASH, PHYSICS as P, SKILL_BALL, SUDDEN_DEATH_OUTSIDE_TIME, TICK_HZ, readRules, suddenDeathStart } from '../config/defaults.ts'
import { startPowertrain } from './powertrain.ts'
import { arenaById, rampSurface } from './maps.ts'
import type { Arena, PickupSpawn, Point, Spawn } from './maps.ts'
import { bodyAngles, clamp, collideVehicles, drive, mix, skillBallHit, trailPoint, wallHit, wallIsAirborneAtHit } from './physics.ts'
import { NEUTRAL } from './protocol.ts'
import { victoryClips, type Victory } from './soundtrack.ts'
import type { Elimination, FlashEvent, Frame, Input, Rider, Skill, SkillBall, StartData, Trail } from './protocol.ts'
import { BOT_STEP_TICKS, BotDrivers } from './bots.ts'
import type { SafeZone, WallProbe, WallSensor } from './bots.ts'
const SKILLS = Object.keys(SKILL_BALL.types) as Skill[]
const BOT_WALL_MARGIN = .24
const BOT_WALL_SPACE = 2.55
const BOT_OWN_WALL_SPACE = 3.05
const EXPERT_PARALLEL_SPACE = 4.6
const OPEN_PATH: WallProbe = { hit: -1, close: false }
const NEAR_WALL: WallProbe = { hit: -1, close: true }
const FOLLOWING_OWN_WALL: WallProbe = { hit: -1, close: true, ownParallel: true }

export function circle(arena: Arena, rules: StartData['rules'], seconds: number) {
  // Treat decimal settings that land within rounding error of a tick as that tick.
  const boundary = seconds + 1e-9
  if (!rules.shrinking || boundary < rules.shrinkStart) return { ring: arena.ring, stage: 0, suddenDeath: false }
  const firstEnd = suddenDeathStart(rules)
  if (boundary < firstEnd) {
    const progress = clamp((seconds - rules.shrinkStart) / rules.shrinkDuration, 0, 1)
    return { ring: mix(arena.ring, arena.target, progress), stage: 1, suddenDeath: false }
  }
  const secondStart = firstEnd + rules.shrinkHold
  if (boundary < secondStart) return { ring: arena.target, stage: 1, suddenDeath: true }
  return { ring: Math.max(0, arena.target - Math.max(0, seconds - secondStart) * rules.shrinkSpeed), stage: 2, suddenDeath: true }
}

const NO_TRAILS: ReadonlySet<Trail> = new Set()
// Arena cells have signed coordinates. Use a numeric key to avoid building
// thousands of temporary strings in each AI search.
const cellKey = (x: number, z: number) => x * 65536 + z
class TrailIndex {
  private cells = new Map<number, Set<Trail>>()
  private sharedCells?: Set<number>
  private owners = new Map<string, Set<Trail>>()
  count = 0
  private updateCells(trail: Trail, add: boolean) {
    const { a, b } = trail
    const pad = P.wallThickness + P.wallHeight
    const xEnd = Math.floor((Math.max(a.x, b.x) + pad) / P.cellSize)
    const zStart = Math.floor((Math.min(a.z, b.z) - pad) / P.cellSize)
    const zEnd = Math.floor((Math.max(a.z, b.z) + pad) / P.cellSize)
    for (let x = Math.floor((Math.min(a.x, b.x) - pad) / P.cellSize); x <= xEnd; x++) {
      for (let z = zStart; z <= zEnd; z++) {
        const key = cellKey(x, z)
        let cell = this.cells.get(key)
        if (cell && this.sharedCells?.delete(key)) {
          cell = new Set(cell)
          this.cells.set(key, cell)
        }
        if (add) {
          if (!cell) this.cells.set(key, cell = new Set())
          cell.add(trail)
        } else if (cell?.delete(trail) && !cell.size) this.cells.delete(key)
      }
    }
  }
  add(trail: Trail) {
    let owned = this.owners.get(trail.owner)
    if (!owned) this.owners.set(trail.owner, owned = new Set())
    owned.add(trail)
    this.count++
    this.updateCells(trail, true)
  }
  remove(trail: Trail) {
    const owned = this.owners.get(trail.owner)
    if (!owned?.delete(trail)) return
    if (!owned.size) this.owners.delete(trail.owner)
    this.count--
    this.updateCells(trail, false)
  }
  removeOwner(owner: string) {
    for (const trail of this.owners.get(owner) ?? []) this.remove(trail)
  }
  // Published segments are immutable. Only copy a shared cell on its first
  // subsequent edit, even if the same flash hits every expert in the arena.
  snapshot(): Pick<TrailIndex, 'count' | 'near'> {
    const copy = new TrailIndex()
    copy.count = this.count
    copy.cells = new Map(this.cells)
    this.sharedCells = new Set(this.cells.keys())
    return copy
  }
  near(a: Point, b: Point, margin = 0): ReadonlySet<Trail> {
    let result: Set<Trail> | undefined
    const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x)
    const minZ = Math.min(a.z, b.z), maxZ = Math.max(a.z, b.z)
    const radius = P.radius + margin
    const search = radius + P.wallThickness
    const xEnd = Math.floor((maxX + search) / P.cellSize)
    const zStart = Math.floor((minZ - search) / P.cellSize)
    const zEnd = Math.floor((maxZ + search) / P.cellSize)
    // Conservative bounds include both the tilted top and the corners of
    // the rider footprint. Only deduplicate segments that can reach the path.
    const pad = Math.max(radius * Math.SQRT2, radius + P.wallHeight) + P.wallThickness / 2
    for (let x = Math.floor((minX - search) / P.cellSize); x <= xEnd; x++) {
      for (let z = zStart; z <= zEnd; z++) {
        const cell = this.cells.get(cellKey(x, z))
        if (!cell) continue
        for (const trail of cell) {
          if (Math.min(trail.a.x, trail.b.x) > maxX + pad || Math.max(trail.a.x, trail.b.x) < minX - pad
              || Math.min(trail.a.z, trail.b.z) > maxZ + pad || Math.max(trail.a.z, trail.b.z) < minZ - pad) continue
          ;(result ??= new Set()).add(trail)
        }
      }
    }
    return result ?? NO_TRAILS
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
  private readonly choices = new Map<string, Victory[]>()
  private victory?: Victory
  private killsAtStart: number[] = []
  private readonly roundKills = new Map<string, number>()
  private mvp?: string
  scores: Record<number, number> = {}
  private readonly inputs = new Map<string, Input>()
  private readonly withdrawn = new Set<string>()
  private afk = new Set<string>()
  private trails: Trail[] = []
  private oldest = 0
  private index = new TrailIndex()
  private removedOwners = new Map<string, number>()
  private eliminatedOwners = new Set<string>()
  private poses = new Map<string, { pitch: number; roll: number }>()
  private anchors = new Map<string, Point>()
  private recent = new Map<string, Trail[]>()
  private events: Elimination[] = []
  private flashes: FlashEvent[] = []
  private trailId = 0
  private expiredId = 0
  private eventId = 0
  private readonly botDrivers: BotDrivers
  private readonly skillSpawns: { spawn: PickupSpawn; refreshAt: number; ball?: SkillBall }[]

  constructor(data: StartData) {
    this.arena = arenaById(data.arena)
    this.rules = readRules(data.rules)
    this.minimumSpeed = this.rules.minimumSpeed / 3.6
    this.skillSpawns = (this.arena.pickupSpawns ?? []).filter(spawn => spawn.pool === 'skills').map(spawn => ({ spawn, refreshAt: 0 }))
    this.botDrivers = new BotDrivers(this.arena, this.rules,
      this.skillSpawns, (path, tick, checkSpace) => this.botWallProbe(path, tick, checkSpace))
    this.riders = data.drivers.map((driver, i) => this.spawn({
      ...driver, x: 0, y: 0, z: 0, yaw: 0, vx: 0, vz: 0, vy: 0, speed: 0, grounded: true,
      lives: this.rules.lives, alive: true, out: 0, protectedUntil: 0, respawnAt: 0,
      ack: 0, kills: 0,
    }, this.arena.spawns[i], this.phaseEnd))
    for (const rider of this.riders) this.scores[rider.team] = 0
  }
  setVictory(id: string, value: unknown) {
    if (!this.riders.some(r => r.id === id && !r.bot)) return
    const clips = victoryClips(value)
    if (clips.length) this.choices.set(id, clips)
    else this.choices.delete(id)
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
    this.poses.delete(rider.id)
    this.botDrivers.reset(rider.id)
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
    if (rider.bot) this.botDrivers.reset(rider.id)
    this.eliminatedOwners.add(rider.id)
    rider.alive = false
    rider.skill = undefined
    rider.lives = Math.max(0, rider.lives - 1)
    rider.respawnAt = rider.lives ? this.tick + this.rules.respawnTime * TICK_HZ : 0
    this.anchors.delete(rider.id)
    this.recent.delete(rider.id)
    const killer = trail && trail.owner !== rider.id ? this.riders.find(r => r.id === trail.owner) : undefined
    if (killer) {
      killer.kills++
      if (killer.team !== rider.team) this.roundKills.set(killer.id, (this.roundKills.get(killer.id) ?? 0) + 1)
    }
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
  private expireTrails() {
    while (this.trails[this.oldest]?.until <= this.tick) {
      const trail = this.trails[this.oldest++]
      this.index.remove(trail)
      this.expiredId = trail.id
    }
    // Eliminations leave holes in the chronological log. Reclaim those as
    // well as expired prefixes, even when the configured lifetime is 10 min.
    const stale = this.trails.length - this.index.count
    if (stale < 512 || stale < this.trails.length / 3) return
    this.trails = this.trailsSince()
    this.oldest = 0
  }
  private trailsSince(cursor?: number) {
    if (cursor !== undefined && cursor >= this.trailId) return []
    let first = this.oldest
    if (cursor !== undefined) {
      // IDs are monotonic but no longer dense after compaction. Deltas are
      // usually just one entry, so limit the search to the possible suffix.
      let end = this.trails.length
      first = Math.max(first, end - (this.trailId - cursor))
      while (first < end) {
        const mid = (first + end) >>> 1
        if (this.trails[mid].id <= cursor) first = mid + 1
        else end = mid
      }
    }
    if (this.trails.length - this.oldest === this.index.count) return this.trails.slice(first)
    const live: Trail[] = []
    for (let i = first; i < this.trails.length; i++) {
      const trail = this.trails[i]
      if (trail.id > (this.removedOwners.get(trail.owner) ?? 0)) live.push(trail)
    }
    return live
  }
  private addTrail(rider: Rider, previous: Rider) {
    const pose = this.poses.get(rider.id) ?? { pitch: 0, roll: 0 }
    const b = trailPoint(this.arena, rider, pose.pitch, pose.roll)
    const anchor = this.anchors.get(rider.id)
    const a = anchor ?? (previous.alive ? trailPoint(this.arena, previous, pose.pitch, pose.roll) : undefined)
    if (!a) { this.anchors.set(rider.id, b); return }
    const rise = b.y - a.y
    const run = Math.hypot(b.x - a.x, b.z - a.z)
    if (run < .00001 || (anchor && Math.hypot(run, rise) < P.trailSpacing)) return
    const trail = { id: ++this.trailId, owner: rider.id, team: rider.team, color: rider.color, a, b, until: this.tick + this.rules.trailTime * TICK_HZ }
    this.trails.push(trail)
    this.index.add(trail)
    this.anchors.set(rider.id, b)
    const list = this.recent.get(rider.id) ?? []
    list.push(trail)
    while (list.length > 4) list.shift()
    this.recent.set(rider.id, list)
  }
  private lightWall(rider: Rider, old: Point, trails = this.index.near(old, rider), tick = this.tick, margin = 0, recent = this.recent) {
    let best: Trail | undefined
    let first = Infinity
    for (const trail of trails) {
      if (trail.until <= tick) continue
      if (trail.owner === rider.id) {
        if (recent.get(rider.id)?.includes(trail)
          && Math.hypot(old.x - trail.b.x, old.z - trail.b.z) < P.ownClearance) continue
      } else if (trail.team === rider.team && !this.rules.friendlyFire) continue
      const hit = wallHit(old, rider, trail, margin)
      if (hit !== undefined && hit < first) { first = hit; best = trail }
    }
    return best
  }
  private botWallProbe(path: Rider[], endTick: number, checkSpace = true,
    index: Pick<TrailIndex, 'count' | 'near'> = this.index, recentByOwner = this.recent): WallProbe {
    if (!index.count) return OPEN_PATH
    const rider = path[path.length - 1]
    const expert = rider.bot === 3
    let minX = path[0].x, maxX = minX, minZ = path[0].z, maxZ = minZ
    for (const { x, z } of path) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x)
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z)
    }
    // Share the spatial search, then sweep every segment of the sampled curve.
    const margin = checkSpace ? (expert ? EXPERT_PARALLEL_SPACE : BOT_OWN_WALL_SPACE) : BOT_WALL_MARGIN
    const trails = index.near({ x: minX, y: 0, z: minZ }, { x: maxX, y: 0, z: maxZ }, margin)
    if (!trails.size) return OPEN_PATH
    for (let i = 1; i < path.length; i++) {
      const tick = endTick - (path.length - 1 - i) * BOT_STEP_TICKS
      if (tick >= path[i].protectedUntil && this.lightWall(path[i], path[i - 1], trails, tick, BOT_WALL_MARGIN, recentByOwner)) {
        return { hit: i, close: true }
      }
    }
    if (!checkSpace) return OPEN_PATH
    const forwardX = Math.sin(rider.yaw), forwardZ = Math.cos(rider.yaw)
    const recent = recentByOwner.get(rider.id)
    let close = false
    for (const trail of trails) {
      if (trail.until <= endTick) continue
      const own = trail.owner === rider.id
      if (own && recent?.includes(trail)) {
        // The wall that the bike is currently leaving behind should not make it swerve.
        const a = (trail.a.x - rider.x) * forwardX + (trail.a.z - rider.z) * forwardZ
        const b = (trail.b.x - rider.x) * forwardX + (trail.b.z - rider.z) * forwardZ
        if (Math.max(a, b) < -.25) continue
      } else if (!own && trail.team === rider.team && !this.rules.friendlyFire) continue
      if (expert && own && !recent?.includes(trail)) {
        const dx = trail.b.x - trail.a.x, dz = trail.b.z - trail.a.z
        const lengthSquared = dx * dx + dz * dz
        const along = (rider.x - trail.a.x) * dx + (rider.z - trail.a.z) * dz
        const parallel = forwardX * dx + forwardZ * dz
        if (lengthSquared > 0 && along >= 0 && along <= lengthSquared && parallel ** 2 > lengthSquared * .72
            && wallHit(rider, rider, trail, EXPERT_PARALLEL_SPACE) !== undefined) return FOLLOWING_OWN_WALL
      }
      if (!close && wallHit(rider, rider, trail, own ? BOT_OWN_WALL_SPACE : BOT_WALL_SPACE) !== undefined) {
        if (!expert) return NEAR_WALL
        close = true
      }
    }
    return close ? NEAR_WALL : OPEN_PATH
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
  private clearRound() {
    for (const slot of this.skillSpawns) { slot.ball = undefined; slot.refreshAt = 0 }
    this.expiredId = this.trailId
    this.trails = []
    this.oldest = 0
    this.index = new TrailIndex()
    this.removedOwners.clear()
    this.eliminatedOwners.clear()
    this.anchors.clear()
    this.recent.clear()
    for (const rider of this.riders) rider.out = 0
  }
  private detonate(source: Rider, riders: Rider[], zone?: SafeZone) {
    // Use the same pre-move poses for everyone, even if a rider dies this tick.
    const { x, y, z } = source
    const distances: Record<string, number> = {}
    // Only make a copy if a sighted expert is hit. All observers of this
    // detonation share the same read-only wall data.
    let snapshot: WallSensor | undefined
    const rememberWalls = () => {
      if (snapshot) return snapshot
      const index = this.index.snapshot()
      const recent = new Map(Array.from(this.recent, ([id, list]) => [id, list.slice()]))
      snapshot = (path, tick, space) => this.botWallProbe(path, tick, space, index, recent)
      return snapshot
    }
    for (const rider of riders) {
      if (!rider.alive || rider === source) continue
      const distance = Math.hypot(rider.x - x, rider.y - y, rider.z - z)
      if (!rider.bot) distances[rider.id] = distance
      else if (distance <= FLASH.maxDistance && (distance < FLASH.near || this.botDrivers.sees(rider, source))) {
        this.botDrivers.flash(rider, riders, this.tick, zone, rememberWalls)
      }
    }
    this.flashes.push({ tick: this.tick, owner: source.id, position: { x, y, z }, distances })
  }
  private countdown() {
    this.flashes = []
    this.winner = null
    this.victory = undefined
    this.roundKills.clear()
    this.mvp = undefined
    this.suddenDeath = false
    this.phase = 'countdown'
    this.phaseEnd = this.tick + P.countdown * TICK_HZ
    this.riders = this.riders.map((r, i) => this.withdrawn.has(r.id) ? r
      : this.spawn({ ...r, lives: this.rules.lives, respawnAt: 0 }, this.arena.spawns[i], this.phaseEnd))
  }
  restartRound(round: number) {
    // A room keeps running while the host is in the menu. Never roll back a later round.
    if (round !== this.round || this.phase === 'finished') return false
    if (this.phase === 'break' && this.winner !== null) this.scores[this.winner]--
    this.clearRound()
    this.events = []
    // Keep stream cursors and input sequences monotonic across retries.
    for (const [i, rider] of this.riders.entries()) {
      rider.kills = this.killsAtStart[i] ?? 0
      if (rider.bot) continue
      rider.ack = Math.max(rider.ack, this.inputs.get(rider.id)?.seq ?? 0)
      this.inputs.set(rider.id, { ...NEUTRAL, seq: rider.ack })
    }
    this.countdown()
    return true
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
      this.killsAtStart = this.riders.map(rider => rider.kills)
      this.countdown()
      return
    }
    const freeDrive = this.phase === 'break'
    const seconds = (this.tick - this.startedAt) / TICK_HZ
    const { ring, suddenDeath } = freeDrive ? { ring: this.arena.ring, suddenDeath: false } : circle(this.arena, this.rules, seconds)
    const enteringSuddenDeath = suddenDeath && !this.suddenDeath
    this.suddenDeath = suddenDeath
    const outsideTicks = (suddenDeath ? SUDDEN_DEATH_OUTSIDE_TIME : this.rules.outsideTime) * TICK_HZ
    const zone = (this.rules.shrinking || this.arena.bowlDepth) && !freeDrive ? {
      ring, outsideTicks,
      closing: ring - circle(this.arena, this.rules, seconds + 1).ring,
      suddenIn: this.rules.shrinking && !suddenDeath ? suddenDeathStart(this.rules) - seconds : Infinity,
    } : undefined
    this.expireTrails()
    while (this.flashes.length && this.tick - this.flashes[0].tick >= TICK_HZ * (FLASH.hold + FLASH.fade)) this.flashes.shift()
    while (this.events.length && this.tick - this.events[0].tick >= TICK_HZ * 8) this.events.shift()
    const old = this.riders
    const moved = old.map(r => {
      if (!r.alive) {
        return r
      }
      const input = r.bot ? this.botDrivers.input(r, old, this.tick, zone)
        : this.inputs.get(r.id) ?? NEUTRAL
      const next = drive(r, input, this.arena, 1 / TICK_HZ, this.minimumSpeed)
      const pose = this.poses.get(r.id)
      const turn = next.yaw - r.yaw
      this.poses.set(r.id, bodyAngles(this.arena, next, Math.atan2(Math.sin(turn), Math.cos(turn)),
        1 / TICK_HZ, pose?.pitch ?? 0, pose?.roll ?? 0))
      return next
    })
    this.riders = moved
    for (let i = 0; i < moved.length; i++) {
      const use = moved[i].skill?.lastUse
      if (use?.kind === 'flash' && use !== old[i].skill?.lastUse) this.detonate(old[i], old, zone)
    }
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
        rider.out = 0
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
      const belowDeck = this.arena.bowlDepth && !r.grounded && r.y < rampSurface(this.arena, r.x, r.z).y + P.halfHeight - .001
      const isOutside = zone && (belowDeck || ring <= 0 || Math.hypot(r.x - this.arena.center.x, r.z - this.arena.center.z) > ring)
      r.out = isOutside ? r.out + 1 : 0
      if (r.out >= outsideTicks) { this.eliminate(r, 'outside'); continue }
      if (!protectedNow && (!this.arena.bowlDepth || r.grounded) && r.speed < this.minimumSpeed) this.eliminate(r, 'stall')
    }
    this.clearEliminatedTrails()
    this.updateSkillBalls(old)
    for (const [i, r] of this.riders.entries()) {
      if (!r.alive || this.tick < r.protectedUntil) continue
      this.addTrail(r, old[i])
    }
    let lastTeam: number | null = null
    for (const r of this.riders) {
      if (!r.alive && !r.lives) continue
      if (lastTeam !== null && lastTeam !== r.team) return
      lastTeam = r.team
    }
    this.winner = lastTeam
    // Freeze the winning side's MVP before free driving or a disconnect can change the roster.
    const winners = this.riders.filter(r => r.team === lastTeam && !this.withdrawn.has(r.id))
    const kills = (r: Rider) => this.roundKills.get(r.id) ?? 0
    const [best] = [...winners].sort((a, b) => kills(b) - kills(a) || Number(b.alive) - Number(a.alive) || b.lives - a.lives)
    this.mvp = best?.id
    // Prefer the MVP's music, falling back to the existing team playlist.
    const team = winners.filter(r => this.choices.has(r.id))
    const dj = team.find(r => r.id === this.mvp) ?? team.find(r => r.alive) ?? team[0]
    const clips = dj && this.choices.get(dj.id)
    this.victory = clips && clips[Math.floor(Math.random() * clips.length)]
    if (this.winner !== null) this.scores[this.winner]++
    this.phase = 'break'
    this.phaseEnd = this.tick + P.roundBreak * TICK_HZ
    this.clearRound()
  }
  snapshot(afterTrail?: number, afterEvent = 0, afterTick = -1): Frame {
    const time = this.phase === 'countdown' ? 0 : Math.max(0, (this.tick - this.startedAt) / TICK_HZ)
    const { ring, stage } = this.phase === 'break' ? { ring: this.arena.ring, stage: 0 } : circle(this.arena, this.rules, time)
    return { tick: this.tick, time, round: this.round, phase: this.phase,
      phaseLeft: Math.max(0, (this.phaseEnd - this.tick) / TICK_HZ), ring, ringStage: stage,
      ...(this.phase === 'playing' && this.suddenDeath ? { suddenDeath: true } : {}),
      ...(this.phase === 'break' && this.mvp ? { mvp: this.mvp } : {}),
      ...(this.phase === 'break' && this.victory ? { victory: this.victory } : {}),
      riders: this.riders.map(r => ({ ...r })), scores: { ...this.scores }, winner: this.winner,
      events: afterEvent >= this.eventId ? [] : this.events.filter(event => event.id > afterEvent),
      ...(this.flashes.length && this.flashes[this.flashes.length - 1].tick > afterTick
        ? { flashes: this.flashes.filter(f => f.tick > afterTick) } : {}),
      skillBalls: this.skillSpawns.flatMap(slot => slot.ball ? [slot.ball] : []),
      trails: this.trailsSince(afterTrail),
      removedThrough: this.expiredId, removedOwners: Object.fromEntries(this.removedOwners),
      trailCursor: this.trailId, activeTrails: this.index.count, full: afterTrail === undefined }
  }
}

