import type { Driver, Frame, Input, Rider, Trail, TrailPoint } from './protocol.ts'
import { RULE_LIMITS, TICK_HZ } from '../config/defaults.ts'

export const COMPACT_FRAME_PROTOCOL = 'deadline-frame.v1'
// A join or preferences update can carry five 4096-character music links.
export const MAX_CLIENT_MESSAGE = 24 * 1024
export const SEAT_REPLACED_CLOSE_CODE = 4001
export const SERVER_SHUTDOWN_CLOSE_CODE = 4002

// Ordered WebRTC delivery lets a snapshot span messages without publishing a partial wall.
export const TRAILS_PER_BATCH = 96
const maxTrails = 8 * TICK_HZ * RULE_LIMITS.trailTime[1]
type PackedPoint = [number, number, number, number, number, number, number, number, number]
type PackedTrail = [number, string, number, number | null, number, PackedPoint, PackedPoint]
type Batch = { tick: number; offset: number; total: number; trails: (Trail | PackedTrail)[] }

// Only trim the outgoing copy. Five decimal places keep errors below 0.01 mm
// per axis and also keep both ends of a shared seam identical after a resume.
const units = 100_000
const fixed = (value: number) => Math.round(value * units)
function packPoint({ x, y, z, up, right }: TrailPoint): PackedPoint | undefined {
  if (!up || !right) return
  return [fixed(x), fixed(y), fixed(z), fixed(up.x), fixed(up.y), fixed(up.z),
    fixed(right.x), fixed(right.y), fixed(right.z)]
}
function unpackPoint([x, y, z, ux, uy, uz, rx, ry, rz]: PackedPoint): TrailPoint {
  return { x: x / units, y: y / units, z: z / units,
    up: { x: ux / units, y: uy / units, z: uz / units },
    right: { x: rx / units, y: ry / units, z: rz / units } }
}
function packTrail(t: Trail): PackedTrail | Trail {
  const a = packPoint(t.a), b = packPoint(t.b)
  return a && b ? [t.id, t.owner, t.team, t.color ?? null, t.until, a, b] : t
}
function unpackTrail(t: PackedTrail | Trail): Trail {
  if (!Array.isArray(t)) return t
  const [id, owner, team, color, until, a, b] = t
  return { id, owner, team, ...(color === null ? {} : { color }), until, a: unpackPoint(a), b: unpackPoint(b) }
}

export function* splitFrame(message: { kind: string; frame: Pick<Frame, 'trails' | 'tick'> }, peer = false) {
  const { trails, tick } = message.frame
  for (let offset = 0; offset < trails.length; offset += TRAILS_PER_BATCH) {
    const batch = trails.slice(offset, offset + TRAILS_PER_BATCH)
    yield JSON.stringify({ kind: 'trail-batch', tick, offset, total: trails.length,
      trails: peer ? batch.map(packTrail) : batch })
  }
  yield JSON.stringify({ ...message, trailCount: trails.length, frame: { ...message.frame, trails: [] } })
}

export class TrailAssembly {
  private pending?: { tick: number; total: number; trails: Trail[] }
  append({ tick, offset, total, trails }: Batch) {
    if (!Number.isSafeInteger(total) || total > maxTrails || !Number.isSafeInteger(tick)
        || !Array.isArray(trails) || !trails.length || trails.length > TRAILS_PER_BATCH) return false
    const frame = this.pending ??= { tick, total, trails: [] }
    if (tick !== frame.tick || total !== frame.total || offset !== frame.trails.length || offset + trails.length > total) return false
    for (const trail of trails) frame.trails.push(unpackTrail(trail))
    return true
  }
  finish(frame: Pick<Frame, 'trails' | 'tick'>, count?: number) {
    const pending = this.pending
    if (!pending) return count === undefined
    if (frame.tick !== pending.tick || count !== pending.total || pending.trails.length !== count || frame.trails.length) return false
    frame.trails = pending.trails
    this.pending = undefined
    return true
  }
}

type CompactInput = [seq: number, steer: number, throttle: number, brake: number, auto: 0 | 1, ability?: string]

export function packInput(input: Input): CompactInput {
  const packed: CompactInput = [input.seq, input.steer, input.throttle, input.brake, input.auto ? 1 : 0]
  if (input.ability !== undefined) packed.push(input.ability)
  return packed
}

export function unpackInput(value: unknown): Input | undefined {
  if (!Array.isArray(value) || value.length < 5 || value.length > 6) return
  const [seq, steer, throttle, brake, auto, ability] = value
  if (auto !== 0 && auto !== 1) return
  return { seq, steer, throttle, brake, auto: auto === 1, ...(typeof ability === 'string' ? { ability } : {}) }
}

const trim = (value: number) => fixed(value) / units
const keep = (value: number) => value
function packRiderState(r: Rider, precision = keep) {
  const motor = r.powertrain
  return [precision(r.x), precision(r.y), precision(r.z), precision(r.yaw), precision(r.vx), precision(r.vy), precision(r.vz),
    precision(r.speed), r.grounded, r.lives, r.alive, r.out, r.protectedUntil, r.respawnAt, r.ack, r.kills,
    motor ? [motor.gear, precision(motor.rpm), precision(motor.load), motor.shift, motor.backfire,
      ...(motor.brake ? [precision(motor.brake)] : [])] as const : null,
    ...(r.skill ? [r.skill] as const : [] as const)] as const
}

function packRider(r: Rider) {
  return [r.id, r.name, r.team, r.color ?? null, r.bot ?? null, ...packRiderState(r)] as const
}

type PackedRider = ReturnType<typeof packRider>
type CompactFrame = Omit<Frame, 'riders'> & { riders: PackedRider[] }
type RiderState = ReturnType<typeof packRiderState>
type RosterFrame = Omit<Frame, 'riders' | 'trails'> & { riders: RiderState[]; trails: (Trail | PackedTrail)[] }

export function riderIdentity({ id, name, team, color, bot }: Rider): Driver {
  return { id, name, team, ...(color === undefined ? {} : { color }), ...(bot === undefined ? {} : { bot }) }
}

function unpackRiderState(packed: RiderState, driver: Driver): Rider {
  const [x, y, z, yaw, vx, vy, vz, speed, grounded, lives, alive, out, protectedUntil, respawnAt, ack, kills, motor, skill] = packed
  return { ...driver,
    x, y, z, yaw, vx, vy, vz, speed, grounded, lives, alive, out, protectedUntil, respawnAt, ack, kills, ...(skill ? { skill } : {}),
    ...(motor ? { powertrain: { gear: motor[0], rpm: motor[1], load: motor[2], shift: motor[3], backfire: motor[4],
      ...(motor[5] ? { brake: motor[5] } : {}) } } : {}) }
}

function unpackRider(packed: PackedRider): Rider {
  const [id, name, team, color, bot, ...state] = packed
  return unpackRiderState(state, { id, name, team, ...(color === null ? {} : { color }), ...(bot === null ? {} : { bot }) })
}

export function packFrame(frame: Frame): CompactFrame {
  return { ...frame, riders: frame.riders.map(packRider) }
}

export function unpackFrame(frame: CompactFrame): Frame {
  return { ...frame, riders: frame.riders.map(unpackRider) }
}

// Match keeps riders in start order, including defeated and withdrawn riders.
export function packRosterFrame(frame: Frame, peer = false): RosterFrame {
  return { ...frame, riders: frame.riders.map(r => packRiderState(r, peer ? trim : keep)),
    trails: peer ? frame.trails.map(packTrail) : frame.trails }
}

export function unpackRosterFrame(frame: RosterFrame, drivers: readonly Driver[]): Frame {
  return { ...frame, riders: frame.riders.map((state, i) => unpackRiderState(state, drivers[i])),
    trails: frame.trails.length ? frame.trails.map(unpackTrail) : [] }
}
