import { PHYSICS, POWERTRAIN as P } from '../config/defaults.ts'

export type Powertrain = { gear: number; rpm: number; load: number; shift: number; backfire: number; brake?: number }

function linkedRpm(speed: number, gear: number) {
  return speed * P.redline / P.redlineSpeeds[gear - 1]
}

export function startPowertrain(speed = 0): Powertrain {
  const index = P.redlineSpeeds.findIndex(limit => speed < limit * P.fullLoadUpshift / P.redline)
  const gear = index < 0 ? P.redlineSpeeds.length : index + 1
  return { gear, rpm: Math.max(P.idle, Math.min(P.redline, linkedRpm(speed, gear))), load: 0, shift: 0, backfire: 0 }
}

function canPullOverdrive(speed: number, load: number, resistance: number) {
  const gear = P.redlineSpeeds.length
  const rpm = Math.min(P.redline, Math.max(P.idle, linkedRpm(speed, gear)))
  const thrust = PHYSICS.acceleration * driveTorque({ gear, rpm, load, shift: 0, backfire: 0 }, speed)
  return thrust > resistance
}

export function stepPowertrain(previous: Powertrain, speed: number, throttle: number, brake: number,
  grounded: boolean, resistance: number, dt: number): Powertrain {
  let { gear, shift } = previous
  const load = brake > .03 ? 0 : throttle
  const up = P.lightLoadUpshift + load * (P.fullLoadUpshift - P.lightLoadUpshift)
  const down = 3450 + load * 3250 + brake * 800
  const linked = linkedRpm(speed, gear)
  const topGear = P.redlineSpeeds.length
  let backfire = Math.max(0, previous.backfire - dt)
  if (previous.load > .64 && load < .16 && previous.rpm > 6800) backfire = P.backfireTime
  if (shift > 0) shift = Math.max(0, shift - dt)
  else if (shift < 0) shift = Math.min(0, shift + dt)
  else if (grounded && gear < topGear && load > .1 && linked >= up && previous.rpm >= up
    && (gear + 1 < topGear || canPullOverdrive(speed, load, resistance))) {
    gear++
    shift = P.upshiftTime
    if (load > .78 && linked > 9200) backfire = P.backfireTime
  } else if (grounded && gear > 1 && linkedRpm(speed, gear - 1) < up - 500
    && (linked < down || (gear === topGear && load >= .7 && !canPullOverdrive(speed, load, resistance)))) {
    gear--
    shift = -P.downshiftTime
    if (brake > .1 && linkedRpm(speed, gear) > 5200) backfire = P.backfireTime
  }
  const clutch = gear === 1 ? load * P.clutchRpmGain : 0
  const blip = shift < 0 ? 1350 * Math.min(1, -shift / P.downshiftTime) : 0
  const coupled = linkedRpm(speed, gear)
  const target = Math.min(P.redline, Math.max(P.idle + clutch, coupled + blip))
  // Near redline the clutch is fully engaged and RPM must track the wheel closely.
  const coupling = 15 * Math.min(1, Math.max(0, (coupled / P.redline - .75) / .24))
  const response = shift < 0 ? 24 : shift > 0 ? P.upshiftRpmResponse : target > previous.rpm ? P.rpmRise + coupling : P.rpmFall
  const rpm = previous.rpm + (target - previous.rpm) * (1 - Math.exp(-response * dt))
  return { gear, rpm, load, shift, backfire, ...(brake > .03 ? { brake } : {}) }
}

export function driveTorque(engine: Powertrain, speed: number) {
  const revs = engine.rpm / P.redline
  const curve = 1.06 - .56 * (revs - .73) ** 2 - .22 * Math.max(0, (revs - .85) / .15)
  const gearing = 1.15 - (engine.gear - 1) * .046
  const overdrive = engine.gear === P.redlineSpeeds.length ? P.overdriveTorqueScale : 1
  const cut = engine.shift > 0 ? .05 + .8 * (1 - engine.shift / P.upshiftTime) ** 3
    : engine.shift < 0 ? .54 : 1
  const overrev = Math.max(0, (linkedRpm(speed, engine.gear) / P.redline - .98) / .07)
  const limiter = Math.max(.04, 1 - overrev)
  return engine.load * curve * gearing * overdrive * cut * limiter
}
