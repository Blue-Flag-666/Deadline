import test from 'node:test'
import assert from 'node:assert/strict'
import { Match, circle } from '../src/shared/simulation.ts'
import { drive, trailPoint, wallHit } from '../src/shared/physics.ts'
import { arenaById, bowlHeight, bowlSlope, validateArena } from '../src/shared/maps.ts'
import { DEFAULT_RULES, PHYSICS, POWERTRAIN, SKILL_BALL, TICK_HZ, readRules } from '../src/config/defaults.ts'
import { driveTorque } from '../src/shared/powertrain.ts'
import { NEUTRAL } from '../src/shared/protocol.ts'
import { packRosterFrame, unpackRosterFrame } from '../src/shared/wire.ts'
import { exposure } from '../src/client/flash.ts'
const arena = arenaById('meridian')
const flatArena = { ...arena, half: 5000, obstacles: [], ramps: [] }
const rules = overrides => ({ ...DEFAULT_RULES, ...overrides })
const drivers = [{ id: 'a', team: 0, name: 'Alice' }, { id: 'b', team: 1, name: 'Bob' }]
const get = (overrides, roster = drivers) => {
  const match = new Match({ arena: 'meridian', drivers: roster, rules: rules({ spawnProtection: 0, ...overrides }) })
  advance(match, PHYSICS.countdown * TICK_HZ)
  if (!overrides?.spawnProtection) match.riders[0].protectedUntil = 0
  return match
}
function position(rider, x, z, vx, vz, y = .53) {
  Object.assign(rider, { x, z, y, speed: Math.hypot(vx, vz), vx, vz, yaw: Math.atan2(vx, vz) })
}
const wall = { id: 1, owner: 'b', team: 1, until: 30 * TICK_HZ, a: { x: -15, y: .05, z: 40 }, b: { x: 15, y: .05, z: 40 } }
function addTrail(match, trail) {
  match.trailId = trail.id
  match.trails.push(trail)
  match.index.add(trail)
}
function advance(match, ticks) { for (let i = 0; i < ticks; i++) match.step() }
const ticks = seconds => Math.round(seconds * TICK_HZ)

test('bowl has a level infield, tangent transition and nearly vertical open lip', () => {
  const map = arenaById('bowl')
  assert.equal(map.bowlFlat, 50)
  for (const r of [0, 25, 50]) {
    assert.equal(bowlHeight(map, r), 0)
    assert.equal(bowlSlope(map, r, 0, 1, 0), 0)
  }
  let last = 0
  for (const r of [50.01, 75, 100, 125, 145, 149.99]) {
    const slope = bowlSlope(map, r, 0, 1, 0)
    assert.ok(slope > last)
    assert.ok(Math.abs(slope - (bowlHeight(map, r + .0001) - bowlHeight(map, r - .0001)) / .0002) < .00001)
    assert.equal(bowlSlope(map, r, 0, 0, 1), 0)
    last = slope
  }
  const angle = Math.atan(bowlSlope(map, map.half, 0, 1, 0)) * 180 / Math.PI
  assert.ok(angle > 84 && angle < 90)
  assert.throws(() => validateArena({ ...map, bowlDepth: map.half - map.bowlFlat }))
})

test('unsteered traverses descend the bowl wall, with more inertia at higher speed', () => {
  const map = arenaById('bowl')
  const y = bowlHeight(map, 130) + PHYSICS.halfHeight
  const heights = [10, 25].map(speed => {
    let rider = { alive: true, grounded: true, x: 130, y, z: 0, yaw: 0, vx: 0, vy: 0, vz: speed, speed }
    for (let i = 0; i < TICK_HZ; i++) rider = drive(rider, NEUTRAL, map)
    assert.ok(rider.grounded && rider.vy < 0 && rider.y < y)
    return rider.y
  })
  assert.ok(heights[0] < heights[1])
})

test('a continuous climb preserves road speed and the rear anchor up to takeoff', () => {
  const map = arenaById('bowl')
  let rider = { alive: true, grounded: true, x: 0, y: PHYSICS.halfHeight, z: 0, yaw: 0, vx: 0, vy: 0, vz: 32, speed: 32 }
  const input = { ...NEUTRAL, throttle: 1 }
  for (let i = 0; rider.grounded && i < ticks(12); i++) {
    const next = drive(rider, input, map)
    const distance = Math.hypot(next.z - rider.z, next.y - rider.y)
    assert.ok(Math.abs(distance * TICK_HZ - next.speed) < 1)
    if (next.grounded) {
      const tail = trailPoint(map, next)
      assert.ok(Math.abs(Math.hypot(next.z - tail.z, next.y + PHYSICS.trailAnchor.y - tail.y) - 1.31) < .12)
    }
    rider = next
  }
  assert.ok(!rider.grounded && rider.z > map.half)
  assert.ok(rider.vy > .99 * rider.speed)
})

function launchFromBowl(outsideTime, angle) {
  const match = new Match({ arena: 'bowl', drivers, rules: rules({ shrinking: false, outsideTime }) })
  advance(match, ticks(PHYSICS.countdown))
  const { half, bowlDepth } = match.arena
  assert.equal(half, 150)
  assert.equal(bowlHeight(match.arena, half), bowlDepth)
  const x = Math.sin(angle), z = Math.cos(angle)
  position(match.riders[0], half * x, half * z, 32 * x, 32 * z, bowlDepth + PHYSICS.halfHeight)
  match.step()
  const rider = match.riders[0]
  assert.equal(rider.grounded, false)
  assert.ok(rider.vy > 20 && Math.hypot(rider.x, rider.z) > half)
  assert.equal(rider.out, 1)
  return match
}

test('open bowl has no square wall and eliminates at the timeout with shrinking disabled', () => {
  const match = launchFromBowl(.5, Math.PI / 2)
  advance(match, ticks(.5) - 2)
  assert.equal(match.riders[0].alive, true)
  match.step()
  assert.equal(match.riders[0].alive, false)
  assert.equal(match.snapshot().events.at(-1).reason, 'outside')
})

test('air steering rotates the bike without curving its flight over the bowl lip', () => {
  const match = launchFromBowl(2, Math.PI / 4)
  const { vx, vz, yaw } = match.riders[0]
  match.input('a', { ...NEUTRAL, seq: 1, steer: 1, throttle: 1 })
  advance(match, ticks(1.4))
  const rider = match.riders[0]
  assert.ok(rider.alive && !rider.grounded && rider.out > 0)
  assert.notEqual(rider.yaw, yaw)
  assert.deepEqual([rider.vx, rider.vz], [vx, vz])
})

test('jump routes collect skill balls, replicate held skills, and refresh after the cooldown', () => {
  for (const id of ['meridian', 'relay']) {
    for (const [index, ramp] of arenaById(id).ramps.entries()) {
      const match = new Match({ arena: id, drivers, rules: rules({ shrinking: false }) })
      advance(match, ticks(PHYSICS.countdown))
      const ball = match.snapshot().skillBalls[index]
      assert(ball && Object.hasOwn(SKILL_BALL.types, ball.skill))
      const spawn = match.arena.pickupSpawns.find(item => item.id === ball.id)
      const rider = match.riders[0]
      for (const driver of match.riders) driver.protectedUntil = Infinity
      position(rider, spawn.position.x, spawn.position.z, 0, 0)
      match.step()
      assert(match.snapshot().skillBalls.some(item => item.id === ball.id), 'the ball is out of ground reach')
      position(match.riders[0], ramp.x, ramp.z - ramp.direction * (ramp.d / 2 + 2), 0, ramp.direction * 23)
      match.input('a', { ...NEUTRAL, throttle: 1, seq: 1 })
      while (!match.riders[0].skill?.held && match.tick < ticks(PHYSICS.countdown + 2)) match.step()
      const snapshot = match.snapshot()
      assert.equal(snapshot.riders[0].skill?.held, ball.skill)
      assert(!snapshot.skillBalls.some(item => item.id === ball.id))
      assert.deepEqual(unpackRosterFrame(packRosterFrame(snapshot), drivers).riders[0].skill, snapshot.riders[0].skill)
      // Move the rider out of the route while the empty spawn counts down.
      position(match.riders[0], 65, 65, 0, 0)
      Object.assign(match.riders[0], { grounded: true, vy: 0 })
      match.input('a', { ...NEUTRAL, brake: 1, seq: 2 })
      advance(match, ticks(SKILL_BALL.respawnSeconds) - 1)
      assert(!match.snapshot().skillBalls.some(item => item.id === ball.id))
      match.step()
      assert(match.snapshot().skillBalls.some(item => item.id === ball.id))
    }
  }
  const rider = { ...get().riders[0], skill: { held: 'jump' }, yaw: 0, vx: 0, vz: 16, speed: 16 }
  const action = { ...NEUTRAL, seq: 9, ability: 'activate:9' }
  const airborne = drive(rider, action, flatArena)
  assert(airborne.vy >= SKILL_BALL.jumpSpeed && !airborne.grounded)
  assert.equal(airborne.skill.held, undefined)
  assert.deepEqual(airborne.skill.lastUse, { seq: 9, kind: 'jump' })
  assert(drive(airborne, action, flatArena).vy < airborne.vy)
  let apex = airborne
  while (apex.vy > 0) apex = drive(apex, NEUTRAL, flatArena)
  assert(apex.y - rider.y > 4, 'the skill reaches at least four metres above the launch point')
  const failedAirJump = drive({ ...airborne, skill: { held: 'jump' } }, action, flatArena)
  assert.equal(failedAirJump.skill.held, 'jump')
  assert.equal(failedAirJump.skill.lastUse, undefined)
  const airBoost = drive({ ...airborne, skill: { held: 'boost', usedSeq: 9 } },
    { ...NEUTRAL, seq: 10, ability: 'activate:10', steer: -1, brake: 1 }, flatArena)
  assert.equal(airBoost.skill.held, 'boost')
  assert.equal(airBoost.skill.lastUse, undefined)
  assert.notEqual(airBoost.yaw, airborne.yaw)
  assert.deepEqual([airBoost.vx, airBoost.vz], [airborne.vx, airborne.vz])
  {
    const motor = { ...rider, skill: { held: 'boost' } }
    const boosted = drive(motor, action, flatArena)
    const gainKmh = (boosted.speed - drive(motor, NEUTRAL, flatArena).speed) * 3.6
    assert(Math.abs(gainKmh - SKILL_BALL.boostKmh) < .3, 'one tick applies the full speed impulse')
    assert.equal(boosted.skill.held, undefined)
    assert.deepEqual(boosted.skill.lastUse, { seq: 9, kind: 'boost' })
    assert.equal(drive(boosted, action, flatArena).speed, drive(boosted, NEUTRAL, flatArena).speed)
  }
})

test('automatic transmission reaches eighth, cuts power, pops on lift and returns to first', () => {
  let rider = { ...get().riders[0], x: 0, z: 0, yaw: 0, vx: 0, vz: 0, speed: 0 }
  const up = [], down = []
  let beforeUpshift = 0
  const brakingAt = ticks(14)
  for (let tick = 0; tick < ticks(20); tick++) {
    const previous = rider.powertrain
    const accelerating = tick < brakingAt
    rider = drive(rider, { ...NEUTRAL, throttle: accelerating ? 1 : 0, brake: accelerating ? 0 : .7 }, flatArena)
    const motor = rider.powertrain
    assert(motor.rpm >= POWERTRAIN.idle && motor.rpm <= POWERTRAIN.redline)
    if (tick === 0) assert(motor.rpm < POWERTRAIN.idle + 100)
    if (motor.gear > previous.gear) {
      if (motor.gear === 2) assert(tick >= ticks(.85))
      up.push(motor.gear)
      beforeUpshift = previous.rpm
      assert(previous.rpm >= POWERTRAIN.fullLoadUpshift)
      assert(rider.speed <= POWERTRAIN.redlineSpeeds[previous.gear - 1] * 1.06)
      assert(motor.shift > 0 && driveTorque(motor, rider.speed) < .1)
    }
    if (previous.shift > 0 && motor.shift === 0) {
      const expectedDrop = motor.gear >= 5 && motor.gear <= 7 ? 1650 : 1400
      assert(beforeUpshift - motor.rpm >= expectedDrop)
    }
    if (motor.gear < previous.gear) {
      down.push(motor.gear)
      assert(motor.shift < 0)
    }
    if (tick === brakingAt) assert(motor.backfire > 0)
  }
  assert.deepEqual(up, [2, 3, 4, 5, 6, 7, 8])
  assert.deepEqual(down, [7, 6, 5, 4, 3, 2, 1])
  assert.equal(rider.speed, 0)
})

test('speed settles where drag balances drive and tire scrub slows tighter turns', () => {
  const launch = { ...get().riders[0], x: 0, z: 0, yaw: 0, vx: 0, vz: 0, speed: 0 }
  const accelerate = (seed, steer, duration, throttle = 1) => {
    let rider = seed
    for (let i = 0; i < ticks(duration); i++) {
      rider = drive(rider, { ...NEUTRAL, throttle, steer }, flatArena)
    }
    return rider
  }
  const straight = accelerate(launch, 0, 35)
  assert.equal(accelerate(launch, 0, 25, .65).powertrain.gear, 8, 'eighth follows the same part-throttle shift rule')
  const { speed } = straight
  assert(Math.abs(speed * 3.6 - 150) < .3)
  const drag = PHYSICS.drag + PHYSICS.linearDrag * speed + PHYSICS.airDrag * speed ** 2
  assert(Math.abs(PHYSICS.acceleration * driveTorque(straight.powertrain, speed) - drag) < .05)
  const gentle = accelerate(straight, .35, 3)
  const tight = accelerate(straight, 1, 3)
  const mirrored = accelerate(straight, -1, 3)
  assert(gentle.speed < speed && tight.speed < gentle.speed - 1)
  assert(Math.abs(tight.speed - mirrored.speed) < 1e-8)
  const entryRadius = atSpeed => {
    const entry = accelerate({ ...launch, speed: atSpeed, vz: atSpeed }, 1, 1 / TICK_HZ)
    return atSpeed / (Math.abs(entry.yaw - launch.yaw) * TICK_HZ)
  }
  assert(entryRadius(speed) > entryRadius(30) * 3, 'full steering at top speed takes a much wider line')
  assert(speed - tight.speed < 3.5, 'three seconds of full steering costs less than 13 km/h')
  const sustained = accelerate(tight, 1, 12)
  assert.equal(tight.powertrain.gear, 8)
  assert.equal(sustained.powertrain.gear, 8, 'sustained steering at speed keeps eighth engaged')
  const fast = drive({ ...straight, vz: 45, speed: 45 }, { ...NEUTRAL, throttle: 1 }, flatArena)
  assert(fast.speed < 45 && fast.speed > 44.8)
})

test('configuration accepts broad ranges and rejects invalid or fractional counts', () => {
  assert.equal(readRules({ lives: 999, rounds: 180, trailTime: 600 }).trailTime, 600)
  assert.throws(() => readRules({ lives: 1.42 }))
  assert.throws(() => readRules({ shrinkSpeed: Infinity }))
  assert.throws(() => readRules({ friendlyFire: 1 }))
})

test('flash uses detonation distances, survives a same-tick crash and is consumed once', () => {
  const match = get()
  const [owner, other] = match.riders
  position(owner, 0, 39.5, 0, 25)
  position(other, 0, 37, 0, 25)
  owner.skill = { held: 'flash' }
  addTrail(match, wall)
  match.input(owner.id, { ...NEUTRAL, ability: 'activate:1', seq: 1 })
  match.step()
  assert.equal(match.riders[0].alive, false)
  advance(match, 5)
  const frame = unpackRosterFrame(packRosterFrame(match.snapshot(), true), drivers)
  assert.equal(frame.flashes.length, 1)
  const event = structuredClone(frame.flashes[0])
  assert.equal(match.snapshot(0, 0, event.tick).flashes, undefined)
  assert.deepEqual(event.distances, { b: 2.5 })
  assert.equal(exposure(event, 'a', () => true), undefined)
  assert.equal(exposure(event, 'b', () => false), 'full')
  event.distances.b = 50
  assert.equal(exposure(event, 'b', () => false), 'edges')
  event.distances.b = 50.1
  assert.equal(exposure(event, 'b', () => false), undefined)
  assert.equal(exposure(event, 'b', () => true), 'full')
  event.distances.b = 200
  assert.equal(exposure(event, 'b', () => true), 'full')
  event.distances.b = 200.01
  assert.equal(exposure(event, 'b', () => true), undefined)
  match.restartRound(1)
  assert.equal(match.snapshot().flashes, undefined)
})

function flashEncounter(bot, knownWall = false) {
  const match = new Match({ arena: 'meridian', drivers: [{ ...drivers[0], bot }, drivers[1]], rules: rules({ shrinking: false }) })
  match.phase = 'playing'
  match.tick = 900
  const [ai, enemy] = match.riders
  ai.protectedUntil = enemy.protectedUntil = 0
  position(ai, 0, 30, 0, 26)
  position(enemy, 15, 78, 15, 0)
  // The skill and barrier appear between the last ordinary decision and the flash.
  match.botDrivers.input(ai, match.riders, match.tick)
  ai.skill = { held: 'jump' }
  if (knownWall) addTrail(match, wall)
  enemy.skill = { held: 'flash' }
  match.input(enemy.id, { ...NEUTRAL, throttle: 1, ability: 'activate:1', seq: 1 })
  match.step()
  return match
}

test('blind beginners flinch, standard riders ease off and experts jump a remembered wall', () => {
  const [beginner, standard, expert] = [1, 2, 3].map(level => flashEncounter(level, true))
  for (const match of [beginner, standard, expert]) advance(match, ticks(.25))
  assert.ok(beginner.riders[0].speed < standard.riders[0].speed - 1)
  assert.ok(Math.abs(beginner.riders[0].yaw) > Math.abs(standard.riders[0].yaw))
  assert.equal(expert.riders[0].skill.lastUse?.kind, 'jump')
  advance(expert, ticks(.5))
  assert.ok(expert.riders[0].alive && expert.riders[0].z > wall.a.z)
})

test('blind experts neither see new walls on a second flash nor forget removed walls', () => {
  const unseen = flashEncounter(3)
  addTrail(unseen, wall)
  advance(unseen, ticks(.1))
  unseen.detonate(unseen.riders[1], unseen.riders)
  advance(unseen, ticks(.4))
  assert.equal(unseen.events[0]?.reason, 'trail')
  const remembered = flashEncounter(3, true)
  remembered.index.removeOwner('b')
  advance(remembered, ticks(.25))
  assert.equal(remembered.riders[0].skill.lastUse?.kind, 'jump')
})

test('map data rejects overlapping, out-of-ring and malformed spawn positions', () => {
  const overlapping = structuredClone(arena)
  overlapping.spawns[1] = { ...overlapping.spawns[0] }
  assert.throws(() => validateArena(overlapping), /互相重叠/)
  assert.throws(() => validateArena({ ...arena, ring: 60 }), /出生位/)
  assert.throws(() => validateArena({ ...arena, center: null }), /配置无效/)
  const spawn = { id: 'slot-01', position: { x: 0, y: 2.6, z: 0 }, pool: 'default' }
  assert.equal(validateArena({ ...arena, pickupSpawns: [spawn] }).pickupSpawns[0], spawn)
  assert.throws(() => validateArena({ ...arena, pickupSpawns: [spawn, { ...spawn }] }), /拾取物出生位置或标识无效/)
})
test('circle starts, reaches the map target, holds, and keeps shrinking to zero', () => {
  assert.equal(circle(arena, rules(), 44).stage, 0)
  assert.equal(circle(arena, rules(), 60).ring, (arena.ring + arena.target) / 2)
  assert.equal(circle(arena, rules(), 75).ring, arena.target)
  assert.equal(circle(arena, rules(), 94).stage, 1)
  assert.deepEqual(circle(arena, rules(), 96), { ring: arena.target - 2, stage: 2, suddenDeath: true })
  assert.deepEqual(circle(arena, rules(), 180), { ring: 0, stage: 2, suddenDeath: true })
})
test('swept collision hits a sloped wall and clears above or below it', () => {
  const w = { ...wall, a: { x: -15, y: 3, z: 40 }, b: { x: 15, y: 7, z: 40 } }
  const from = y => ({ x: 0, y, z: 35 })
  const to = y => ({ x: 0, y, z: 45 })
  assert.ok(wallHit(from(5.5), to(5.5), w) > 0)
  assert.equal(wallHit(from(9), to(9), w), undefined)
  assert.equal(wallHit(from(3), to(3), w), undefined)
})
test('a banked trail hits on the lean side and clears the old vertical footprint', () => {
  const up = { x: 0, y: .6, z: .8 }
  const banked = { ...wall, a: { ...wall.a, up }, b: { ...wall.b, up } }
  const at = (x, z) => ({ x, y: .95, z })
  assert.ok(wallHit(at(-25, 41), at(25, 41), banked) > 0)
  assert.equal(wallHit(at(-25, 39.45), at(25, 39.45), banked), undefined)
})
test('a ramp launches the vehicle and gravity returns it to the surface', () => {
  const match = get({})
  const ramp = arena.ramps[0]
  let rider = match.riders[0]
  position(rider, ramp.x, ramp.z, 0, 24, ramp.h / 2 + PHYSICS.halfHeight)
  const rear = trailPoint(arena, rider)
  const floor = ramp.h * (.5 + (rear.z - ramp.z) * ramp.direction / ramp.d)
  // The model root on a ramp is lifted vertically, the attachment rotates with the bike.
  assert.ok(Math.abs(rear.y - floor - PHYSICS.halfHeight - PHYSICS.trailAnchor.y / rear.up.y) < 1e-6)
  position(rider, ramp.x, ramp.z + ramp.d / 2 - .05, 0, 24, ramp.h + .45)
  rider = drive(rider, { ...NEUTRAL, auto: true }, arena)
  assert.equal(rider.grounded, false)
  assert.ok(rider.vy > 0)
  const launch = rider.y
  for (let i = 0; i < ticks(1 / 6); i++) rider = drive(rider, { ...NEUTRAL, auto: true }, arena)
  assert.ok(rider.y > launch)
  for (let i = 0; i < ticks(5 / 3); i++) rider = drive(rider, { ...NEUTRAL, auto: true }, arena)
  assert.equal(rider.grounded, true)
})
test('the high face of a ramp deflects a ground-level rider', () => {
  const match = get({})
  const ramp = arena.ramps[0]
  const rider = match.riders[0]
  position(rider, ramp.x, ramp.z + ramp.d / 2 + .06, 0, -23)
  const result = drive(rider, { ...NEUTRAL, auto: true }, arena)
  assert.ok(result.vz > 0)
  assert.ok(result.vy > 0 && !result.grounded)
  assert.equal(result.y, .53)
})
test('walls deflect a frontal impact above the stall speed and preserve glancing motion', () => {
  const match = get({ shrinking: false })
  const rider = match.riders[0]
  position(rider, arena.half - .64, 40, 30, 0)
  const frontal = drive(rider, NEUTRAL, arena)
  assert.ok(frontal.speed * 3.6 > 60 && frontal.speed * 3.6 < 75)
  assert.ok(frontal.vx < 0 && Math.abs(frontal.vz) > -frontal.vx)
  assert.ok(!frontal.grounded && frontal.vy > 7.4 && frontal.vy <= PHYSICS.maxWallLift)
  const airborne = drive({ ...rider, y: rider.y + 1, grounded: false, vy: -.3 }, NEUTRAL, arena)
  assert.ok(!airborne.grounded && airborne.vy < -.3)
  assert.ok(drive(rider, { ...NEUTRAL, steer: 1 }, arena).vz < 0)
  position(rider, arena.half - 8, 40, 30, 0)
  match.input('a', { ...NEUTRAL, throttle: 1, seq: 1 })
  advance(match, ticks(1.25))
  assert.ok(match.riders[0].alive && match.riders[0].x < frontal.x - 1)
  assert.ok(match.riders[0].grounded)
  position(rider, arena.half - .59, 40, 7, 26)
  const grazing = drive(rider, NEUTRAL, arena)
  assert.ok(grazing.vz > 22)
  assert.ok(Math.abs(grazing.vx) < 1)
  assert.ok(Math.abs(grazing.yaw - rider.yaw) < .25)
  assert.ok(grazing.grounded && grazing.vy === 0)
  position(rider, arena.half - .59, 40, 5, 0)
  assert.ok(drive(rider, NEUTRAL, arena).speed < 5)
})
test('a rider dropping from above lands on the obstacle surface', () => {
  const match = get({})
  const [obstacle] = arena.obstacles
  const rider = match.riders[0]
  position(rider, obstacle.x, obstacle.z, 0, 0, obstacle.h + .55)
  rider.grounded = false
  rider.vy = -8
  const result = drive(rider, NEUTRAL, arena)
  assert.equal(result.grounded, true)
  assert.equal(result.y, obstacle.h + .53)
})
test('an airborne tail is emitted at the vehicle trajectory height', () => {
  const match = get({})
  const a = match.riders[0]
  position(a, 30, 45, 0, 20, 6)
  a.grounded = false
  a.vy = 2
  match.input('a', { ...NEUTRAL, auto: true, seq: 1 })
  advance(match, ticks(.2))
  const airborne = match.snapshot().trails.filter(t => t.owner === 'a' && t.b.y > 4)
  assert.ok(airborne.length > 0)
  assert.notEqual(airborne[0].a.y, airborne[0].b.y)
})
test('wall defeat costs one life, gives credit, and obeys team configuration', () => {
  const roster = [...drivers.map(d => ({ ...d, team: 1 })), { id: 'c', team: 2, name: 'C' }]
  for (const friendlyFire of [false, true]) {
    const match = get({ friendlyFire }, roster)
    position(match.riders[0], 0, 39, 0, 38)
    addTrail(match, wall)
    advance(match, ticks(1 / 30))
    assert.equal(match.riders[0].lives, friendlyFire ? 2 : 3)
    assert.equal(match.riders[1].kills, friendlyFire ? 1 : 0)
  }
})
test('self trail stays dangerous and expiration is removed from delta and full frames', () => {
  const match = get({ friendlyFire: false })
  position(match.riders[0], 0, 39, 0, 38)
  addTrail(match, { ...wall, owner: 'a', team: 0, until: match.tick + ticks(.05) })
  advance(match, ticks(1 / 30))
  assert.equal(match.riders[0].lives, 2)
  assert.equal(match.snapshot().events.at(-1).killer, undefined)
  advance(match, ticks(1 / 60))
  assert.equal(match.snapshot(0).removedThrough, 1)
  assert.equal(match.snapshot().trails.some(t => t.id === 1), false)
})

test('AI scans every leg of its projected path with shared wall rules', () => {
  const match = get({})
  const trail = { ...wall, team: 0 }
  addTrail(match, trail)
  const path = [37.8, 38.5, 39.05, 39.9, 40.6].map(z => ({ ...match.riders[0], x: 0, y: .53, z }))
  const endTick = match.tick + TICK_HZ / 15
  assert.deepEqual(match.botWallProbe(path, endTick), { hit: -1, close: false }, 'a teammate wall is ignored when friendly fire is off')
  match.rules.friendlyFire = true
  assert.equal(match.botWallProbe(path, endTick).hit, 3, 'collision between the sampled checkpoints is detected')
  assert.deepEqual(match.botWallProbe(path.map(r => ({ ...r, y: 3 })), endTick), { hit: -1, close: false }, 'the projected rider clears the wall vertically')
  assert.equal(match.botWallProbe(path.map(r => ({ ...r, protectedUntil: endTick + 1 })), endTick).hit, -1)
  trail.until = match.tick + 1
  assert.deepEqual(match.botWallProbe(path, endTick), { hit: -1, close: false }, 'the wall expires before the projected rider reaches it')
})
test('expert lines up an off-axis ramp to collect a live airborne skill', () => {
  const match = new Match({ arena: 'meridian', drivers: [{ ...drivers[0], bot: 3 }, drivers[1]], rules: rules({ shrinking: false }) })
  match.phase = 'playing'
  match.tick = 900
  match.riders[0].protectedUntil = 0
  match.riders[1].protectedUntil = 100_000
  position(match.riders[0], -40, -25, 0, 25)
  for (let i = 0; i < ticks(3) && !match.riders[0].skill?.held; i++) match.step()
  assert.ok(match.riders[0].skill?.held)
  assert.equal(match.riders[0].grounded, false)
  assert.equal(match.snapshot().skillBalls.some(ball => ball.id === 'west-air'), false)
})
test('expert AI brakes past a light-wall tip and can seal a lane beside the arena wall', () => {
  const scenario = () => {
    const match = new Match({ arena: 'meridian', drivers: [{ ...drivers[0], bot: 3 }, drivers[1]], rules: rules({ shrinking: false }) })
    match.phase = 'playing'
    match.tick = 900
    for (const rider of match.riders) rider.protectedUntil = 0
    return match
  }
  const detour = scenario()
  position(detour.riders[0], 0, 30, 0, 26)
  position(detour.riders[1], -71, -65, 0, 0)
  detour.riders[1].protectedUntil = 100_000
  addTrail(detour, { ...wall, a: { x: -23, y: .03, z: 42 }, b: { x: 4, y: .03, z: 42 } })
  const input = detour.botDrivers.input(detour.riders[0], detour.riders, detour.tick)
  assert(input.brake > 0 && input.steer > .6)
  advance(detour, ticks(1.5))
  assert(detour.riders[0].x > 4.6 && detour.riders[0].z > 42)
  assert.deepEqual(detour.events, [])

  const cutoff = scenario()
  position(cutoff.riders[0], 73, 14, Math.sin(1.22) * 22, Math.cos(1.22) * 22)
  position(cutoff.riders[1], 98, -6, 0, 26)
  cutoff.input('b', { ...NEUTRAL, throttle: .9, seq: 1 })
  for (let tick = 0; tick < ticks(1.8) && !cutoff.events.length; tick++) cutoff.step()
  assert.equal(cutoff.events[0]?.killer, 'a')
  assert.equal(cutoff.events[0]?.victim, 'b')
  assert.equal(cutoff.events[0]?.reason, 'trail')
})
test('AI makes room instead of following a parallel arena wall or light wall', () => {
  for (const lightWall of [false, true]) {
    const match = new Match({ arena: 'meridian', drivers: [{ ...drivers[0], bot: 3 }, drivers[1]], rules: rules({ shrinking: false }) })
    match.phase = 'playing'
    match.tick = 900
    const [rider, opponent] = match.riders
    position(rider, lightWall ? 42.25 : 98, lightWall ? -18 : -40, 0, 23)
    position(opponent, -80, -80, 0, 0)
    rider.protectedUntil = 0
    opponent.protectedUntil = 100_000
    if (lightWall) addTrail(match, { ...wall, a: { x: 40, y: .05, z: -50 }, b: { x: 40, y: .05, z: 62 } })
    advance(match, ticks(2.3))
    const after = match.riders[0]
    assert(after.alive)
    assert(lightWall ? after.x > 47 : after.x < 91, 'the bot moves away from the wall under normal driving')
  }
})
test('AI attack initiative rises across difficulties and expert hunts outside standard range', () => {
  const pursuit = (difficulty, distant) => {
    const match = new Match({ arena: 'meridian', drivers: [{ ...drivers[0], bot: difficulty }, drivers[1]], rules: rules({ shrinking: false }) })
    match.phase = 'playing'
    match.tick = 900
    const [rider, opponent] = match.riders
    position(rider, distant ? -45 : -52, distant ? -38 : -57, distant ? 0 : Math.sin(.05) * 21, distant ? 21 : Math.cos(.05) * 21)
    position(opponent, distant ? 40 : -6, distant ? -25 : -51, 0, 16)
    rider.protectedUntil = opponent.protectedUntil = 0
    match.input('b', { ...NEUTRAL, throttle: .6, seq: 1 })
    advance(match, ticks(2))
    const [a, b] = match.riders
    const gap = Math.hypot(a.x - b.x, a.z - b.z)
    if (!distant) advance(match, ticks(3))
    return { gap, cut: match.events.some(event => event.reason === 'trail' && event.killer === 'a' && event.victim === 'b') }
  }
  const [beginner, standard, expert] = [1, 2, 3].map(difficulty => pursuit(difficulty, false))
  assert(standard.gap < beginner.gap - 12, 'standard starts pursuing a rival the beginner leaves alone')
  assert(expert.cut, 'expert converts the approach into a light-wall elimination')
  assert(pursuit(3, true).gap < pursuit(2, true).gap - 22, 'expert actively closes a gap beyond standard range')
})
test('expert AI leaves a lane that runs alongside its own older light wall', () => {
  const run = difficulty => {
    const match = new Match({ arena: 'meridian', drivers: [{ ...drivers[0], bot: difficulty }, drivers[1]], rules: rules({ shrinking: false }) })
    match.phase = 'playing'
    match.tick = 900
    const [rider, opponent] = match.riders
    position(rider, 44.3, -18, 0, 23)
    position(opponent, -80, -80, 0, 0)
    rider.protectedUntil = 0
    opponent.protectedUntil = 100_000
    addTrail(match, { ...wall, owner: 'a', team: rider.team, a: { x: 40, y: .05, z: -50 }, b: { x: 40, y: .05, z: 62 } })
    advance(match, ticks(2.3))
    assert(match.riders[0].alive)
    return match.riders[0].x
  }
  const [standardX, expertX] = [2, 3].map(run)
  assert(expertX > standardX + 4, `expert leaves more room to its own wall (${expertX} vs ${standardX})`)
})
test('elimination clears only the victim’s trail immediately', () => {
  const match = get({ respawnTime: 0 })
  const own = { ...wall, owner: 'a', team: 0, a: { x: -15, y: .05, z: 60 }, b: { x: 15, y: .05, z: 60 } }
  addTrail(match, own)
  addTrail(match, { ...wall, id: 2 })
  position(match.riders[0], 0, 39, 0, 38)
  match.anchors.delete('a')
  advance(match, ticks(1 / 30))
  assert.deepEqual(match.snapshot().trails.map(t => t.id), [2])
  const cutoff = match.snapshot().removedOwners.a
  assert.ok(cutoff >= 2)
  assert.equal(match.index.near(own.a, own.b).has(own), false)
  assert.equal(match.riders[1].kills, 1)
  match.step()
  assert.equal(match.riders[0].alive, true)
  addTrail(match, { ...own, id: cutoff + 1 })
  assert.deepEqual(match.snapshot(cutoff).trails.map(t => t.id), [cutoff + 1])
})
test('long matches reclaim dead walls without skipping live IDs on reconnect or delta sync', () => {
  const match = get({ trailTime: 600, spawnProtection: 2 }, [...drivers, { id: 'c', team: 2, name: 'C' }])
  for (let id = 1; id <= 1200; id++) {
    addTrail(match, { ...wall, id, owner: id % 2 ? 'a' : 'b', until: match.tick + ticks(600) })
  }
  match.withdraw('a')
  match.step()
  const full = match.snapshot()
  assert.equal(full.trails.length, 600)
  assert.equal(match.trails.length, full.activeTrails)
  assert.equal(full.removedOwners.a, 1200)
  for (const cursor of [0, 33, 730, 1197, 1198, 1200]) {
    assert.deepEqual(match.snapshot(cursor).trails, full.trails.filter(t => t.id > cursor))
  }
})
test('airborne kill follows the wall height at the impact', () => {
  for (const [bottom, airborne] of [[.05, undefined], [2, true]]) {
    const match = get()
    const height = bottom + PHYSICS.wallHeight + PHYSICS.halfHeight - .15
    position(match.riders[0], 0, 39, 0, 38, height)
    match.riders[0].grounded = false
    addTrail(match, { ...wall, a: { ...wall.a, y: bottom }, b: { ...wall.b, y: bottom } })
    advance(match, ticks(1 / 30))
    const kill = match.snapshot().events.at(-1)
    assert.equal(kill.killer, 'b')
    assert.equal(kill.airborne, airborne)
  }
})
test('direct impact below 25 km/h immediately costs a life without kill credit', () => {
  const match = get()
  match.riders[1].protectedUntil = 0
  position(match.riders[0], -1, 45, 8, 0)
  position(match.riders[1], .2, 45, -8, 0)
  match.step()
  assert.ok(match.riders.every(r => r.speed < PHYSICS.trailSpeed && r.lives === 2 && !r.alive && r.kills === 0))
  assert.ok(match.snapshot().events.every(event => event.reason === 'stall' && !event.killer))
})
test('natural deceleration below the threshold immediately costs one life', () => {
  for (const minimumSpeed of [DEFAULT_RULES.minimumSpeed, 45]) {
    const match = get({ minimumSpeed })
    position(match.riders[0], 25, 45, 0, minimumSpeed / 3.6 + .001)
    match.step()
    assert.equal(match.riders[0].lives, 2)
    assert.equal(match.snapshot().events.at(-1).reason, 'stall')
  }
})
test('spawn protection postpones the speed check and starting the wall', () => {
  const match = new Match({ arena: 'meridian', drivers, rules: rules({ spawnProtection: 0 }) })
  advance(match, ticks(PHYSICS.countdown))
  assert.ok(match.riders.every(r => r.alive && r.speed === 0))
  const end = match.riders[0].protectedUntil
  assert.equal(end - match.tick, ticks(PHYSICS.launchProtection))
  position(match.riders[0], 25, 45, 0, 19)
  advance(match, end - match.tick - 1)
  assert.equal(match.snapshot().trails.length, 0)
  assert.equal(match.riders[1].alive, true)
  match.step()
  assert.deepEqual(match.snapshot().trails.map(t => t.owner), ['a'])
  assert.equal(match.riders[1].alive, false)
})
test('a glancing impact above 25 km/h keeps the existing wall connected', () => {
  const match = get({ shrinking: false })
  const edge = arena.half - PHYSICS.radius
  position(match.riders[0], edge - .05, 40, 0, 25)
  match.step()
  const first = match.snapshot().trails[0]
  const rider = match.riders[0]
  position(rider, edge - .01, rider.z, 9, 24)
  match.step()
  assert.ok(match.riders[0].alive && match.riders[0].speed < 24)
  advance(match, ticks(.14))
  const trail = match.snapshot().trails.filter(t => t.owner === 'a')
  assert.ok(trail.length >= 2)
  assert.deepEqual(trail[1].a, first.b)
})
test('re-entering resets the timer and sudden death can eliminate everyone together', () => {
  const match = get({ lives: 3, rounds: 1, shrinkStart: 0, shrinkDuration: 0, shrinkHold: 0, shrinkSpeed: .01, outsideTime: .2 })
  position(match.riders[0], 70, 45, 0, 18)
  advance(match, 5)
  assert.ok(match.riders[0].out > 0)
  position(match.riders[0], 25, 45, 0, 18)
  match.step()
  assert.equal(match.riders[0].out, 0)
  position(match.riders[1], -25, 45, 0, 18)
  match.rules.shrinkSpeed = 100
  match.startedAt = match.tick - TICK_HZ * 20
  match.riders.forEach(r => { r.out = 0 })
  advance(match, ticks(.5) - 1)
  assert.ok(match.riders.every(r => r.alive))
  match.step()
  assert.equal(match.phase, 'break')
  assert.equal(match.winner, null)
  assert.ok(match.riders.every(r => !r.alive && r.lives === 0 && r.respawnAt === 0))
  advance(match, ticks(PHYSICS.roundBreak))
  assert.equal(match.phase, 'finished')
})
test('finishing the first shrink immediately respawns waiting drivers and starts sudden death', () => {
  const roster = [...drivers, { id: 'out', team: 2, name: 'Out' }]
  const match = get({ lives: 3, rounds: 2, shrinkStart: .1, shrinkDuration: .2, shrinkHold: 10, outsideTime: .2 }, roster)
  const [waiting, survivor, eliminated] = match.riders
  Object.assign(waiting, { alive: false, lives: 2, respawnAt: match.tick + ticks(30) })
  Object.assign(eliminated, { alive: false, lives: 0 })
  position(survivor, -15, -18, 0, 18)
  advance(match, ticks(.3) - 1)
  assert.equal(match.riders[0].alive, false)
  assert.equal(match.riders[0].lives, 2)
  assert.equal(match.snapshot().suddenDeath, undefined)
  position(match.riders[1], match.arena.target + 5, 0, 0, 18)
  match.riders[1].out = ticks(.18)
  match.step()
  assert.equal(match.phase, 'playing')
  const frame = match.snapshot()
  assert.equal(frame.ringStage, 1, 'second shrink has to wait for the hold')
  assert.equal(frame.ring, match.arena.target)
  assert.equal(frame.suddenDeath, true)
  assert.equal(unpackRosterFrame(packRosterFrame(frame), roster).suddenDeath, true)
  assert.deepEqual(match.riders.map(r => r.alive), [true, true, false])
  assert.ok(match.riders.every(r => r.lives === 0 && r.respawnAt === 0))
  assert.equal(match.riders[1].out, 1)
  advance(match, ticks(.5) - 2)
  assert.equal(match.riders[1].alive, true)
  match.step()
  assert.equal(match.phase, 'break')
  assert.equal(match.winner, waiting.team)
  assert.deepEqual(match.riders.map(r => r.alive), [true, false, false])
  assert.ok(match.riders.every(r => r.lives === 0 && r.respawnAt === 0))
  advance(match, ticks(PHYSICS.roundBreak))
  assert.equal(match.round, 2)
  assert.ok(match.riders.every(r => r.alive && r.lives === 3))
})
test('default respawn waits five seconds after the elimination tick', () => {
  const match = get({ lives: 2, shrinking: false })
  position(match.riders[0], 0, 38.9, 0, 38)
  addTrail(match, wall)
  advance(match, ticks(1 / 30))
  const rider = match.riders[0]
  const death = match.events.find(event => event.victim === rider.id)
  assert.equal(rider.respawnAt, death.tick + ticks(5))
  advance(match, rider.respawnAt - match.tick - 1)
  assert.equal(match.riders[0].alive, false)
  match.step()
  assert.equal(match.riders[0].alive, true)
})

test('a racer with a pending respawn keeps their team eligible', () => {
  const match = get({ lives: 2, respawnTime: .2, spawnProtection: .2 })
  position(match.riders[0], 0, 38.9, 0, 38)
  match.riders[0].protectedUntil = 0
  addTrail(match, wall)
  advance(match, ticks(1 / 30))
  assert.equal(match.phase, 'playing')
  assert.equal(match.riders[0].alive, false)
  advance(match, ticks(.22))
  assert.equal(match.riders[0].alive, true)
  assert.equal(match.riders[0].lives, 1)
  assert.ok(match.riders[0].protectedUntil > match.tick)
})

test('restarting a live round restores the starting grid and clears only transient game state', () => {
  const match = get({ lives: 3, shrinking: false })
  match.input('a', { ...NEUTRAL, seq: 17, throttle: 1 })
  position(match.riders[0], 0, 39, 0, 38)
  addTrail(match, wall)
  advance(match, ticks(1 / 30))
  const old = match.snapshot()
  assert.equal(old.events.length, 1)
  assert.equal(old.riders[1].kills, 1)
  assert.ok(old.skillBalls.length && old.activeTrails)
  match.riders[1].skill = { held: 'boost' }
  assert.equal(match.restartRound(1), true)
  const fresh = match.snapshot()
  assert.equal(fresh.round, 1)
  assert.equal(fresh.tick, old.tick)
  assert.equal(fresh.phase, 'countdown')
  assert.equal(fresh.phaseLeft, PHYSICS.countdown)
  assert.equal(fresh.time, 0)
  assert.equal(fresh.ring, arena.ring)
  assert.equal(fresh.winner, null)
  assert.equal(fresh.removedThrough, old.trailCursor)
  assert.deepEqual(fresh.trails, [])
  assert.deepEqual(fresh.events, [])
  assert.deepEqual(fresh.skillBalls, [])
  assert.ok(fresh.riders.every((r, i) => r.alive && r.lives === 3 && r.kills === 0 && !r.skill && !r.respawnAt
    && r.x === arena.spawns[i].x && r.z === arena.spawns[i].z && r.speed === 0 && r.protectedUntil > match.phaseEnd))
  advance(match, ticks(1))
  assert.equal(match.restartRound(1), true)
  assert.equal(match.snapshot().phaseLeft, PHYSICS.countdown)
  advance(match, ticks(PHYSICS.countdown))
  assert.equal(match.riders[0].ack, 17)
  assert.equal(match.riders[0].speed, 0, 'pre-restart throttle was cleared')
  match.riders[0].protectedUntil = 0
  position(match.riders[0], 0, 39, 0, 38)
  addTrail(match, { ...wall, id: old.trailCursor + 1 })
  advance(match, ticks(1 / 30))
  assert.ok(match.snapshot().events[0].id > old.events[0].id)
})

test('a retry during the result window rolls back just this round, including kill credit and music', () => {
  const match = get({ lives: 1, rounds: 2, shrinking: false })
  const clip = { url: 'https://example.org/win.mp3', start: 3 }
  match.setVictory('b', [clip])
  function win() {
    match.riders[0].protectedUntil = 0
    position(match.riders[0], 0, 39, 0, 38)
    addTrail(match, { ...wall, id: match.snapshot().trailCursor + 1 })
    advance(match, ticks(1 / 30))
    assert.equal(match.phase, 'break')
    assert.deepEqual(match.snapshot().victory, clip)
  }
  win()
  advance(match, match.phaseEnd - match.tick + ticks(PHYSICS.countdown))
  win()
  assert.equal(match.scores[1], 2)
  assert.equal(match.riders[1].kills, 2)
  assert.equal(match.restartRound(1), false, 'a stale request must not touch a later round')
  assert.equal(match.restartRound(2), true)
  assert.equal(match.round, 2)
  assert.equal(match.scores[1], 1)
  assert.equal(match.riders[1].kills, 1)
  assert.equal(match.snapshot().victory, undefined)
  advance(match, ticks(PHYSICS.countdown))
  win()
  advance(match, match.phaseEnd - match.tick)
  assert.equal(match.phase, 'finished')
  assert.equal(match.scores[1], 2)
  assert.equal(match.restartRound(2), false)
})

test('restarting never resurrects a departed driver', () => {
  const match = get({}, [...drivers, { id: 'c', team: 2, name: 'Chris' }])
  match.withdraw('c')
  match.restartRound(1)
  assert.equal(match.riders[2].alive, false)
  assert.equal(match.riders[2].lives, 0)
  assert.deepEqual(match.snapshot().events, [])
})

test('only surviving teammates can drive during a round break and separate wins tie the match', () => {
  const roster = [drivers[0], { id: 'ally', team: 0, name: 'Ally' }, drivers[1], { id: 'rival', team: 1, name: 'Rival' }]
  const match = get({ lives: 2, rounds: 2, respawnTime: .2, shrinking: false }, roster)
  const finishRound = (team, keepAlive) => {
    for (const rider of match.riders) {
      rider.protectedUntil = 0
      if (keepAlive(rider)) position(rider, rider.x, rider.z, 0, 16)
      else if (rider.team !== team) rider.lives = 1
    }
    match.step()
    assert.equal(match.phase, 'break')
    assert.equal(match.winner, team)
    assert.equal(match.snapshot().phaseLeft, 7.5)
  }
  finishRound(0, rider => rider.id === 'a')
  const ally = match.riders[1]
  assert.equal(ally.lives, 1)
  assert.equal(ally.alive, false)
  const allyZ = ally.z
  const startZ = match.riders[0].z
  advance(match, ticks(.4))
  assert.ok(match.riders[0].z > startZ + 4)
  assert.equal(match.riders[1].alive, false, 'the winning team’s eliminated player stays eliminated')
  assert.equal(match.riders[1].z, allyZ)
  assert.equal(match.snapshot().activeTrails, 0)

  advance(match, ticks(7.5) - ticks(.4) - 1)
  assert.equal(match.phase, 'break')
  match.step()
  assert.equal(match.phase, 'countdown')
  assert.equal(match.winner, null)
  assert.ok(match.riders.every(rider => rider.alive && rider.lives === 2))
  advance(match, ticks(PHYSICS.countdown))
  finishRound(1, rider => rider.team === 1)
  advance(match, ticks(7.5) - 1)
  assert.equal(match.phase, 'break')
  match.step()
  const final = match.snapshot()
  assert.equal(final.phase, 'finished')
  assert.deepEqual(final.scores, { 0: 1, 1: 1 })
  assert.equal(final.winner, null)
})

