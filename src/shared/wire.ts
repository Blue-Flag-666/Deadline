import type { Driver, Frame, Input, Rider } from './protocol.ts'

export const COMPACT_FRAME_PROTOCOL = 'deadline-frame.v1'
export const SEAT_REPLACED_CLOSE_CODE = 4001
export const SERVER_SHUTDOWN_CLOSE_CODE = 4002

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

function packRiderState(r: Rider) {
  const motor = r.powertrain
  return [r.x, r.y, r.z, r.yaw, r.vx, r.vy, r.vz,
    r.speed, r.grounded, r.lives, r.alive, r.out, r.protectedUntil, r.respawnAt, r.ack, r.kills,
    motor ? [motor.gear, motor.rpm, motor.load, motor.shift, motor.backfire, ...(motor.brake ? [motor.brake] : [])] as const : null,
    ...(r.skill ? [r.skill] as const : [] as const)] as const
}

function packRider(r: Rider) {
  return [r.id, r.name, r.team, r.color ?? null, r.bot ?? null, ...packRiderState(r)] as const
}

type PackedRider = ReturnType<typeof packRider>
export type CompactFrame = Omit<Frame, 'riders'> & { riders: PackedRider[] }
type RiderState = ReturnType<typeof packRiderState>
type RosterFrame = Omit<Frame, 'riders'> & { riders: RiderState[] }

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
export function packRosterFrame(frame: Frame): RosterFrame {
  return { ...frame, riders: frame.riders.map(packRiderState) }
}

export function unpackRosterFrame(frame: RosterFrame, drivers: readonly Driver[]): Frame {
  return { ...frame, riders: frame.riders.map((state, i) => unpackRiderState(state, drivers[i])) }
}
