import test from 'node:test'
import assert from 'node:assert/strict'
import { ChaseCollision } from '../src/client/cameraCollision.ts'
import { CAMERA, PHYSICS } from '../src/config/defaults.ts'
import { arenaById } from '../src/shared/maps.ts'

test('a parallel chase keeps its height along rails, tall islands and ramp sides', () => {
  const camera = new ChaseCollision()
  const y = PHYSICS.halfHeight + CAMERA.chaseFocusHeight
  const margin = .16
  const horizontal = CAMERA.chaseDistance * Math.cos(CAMERA.chasePitch)
  const height = y + CAMERA.chaseDistance * Math.sin(CAMERA.chasePitch)
  const rail = arenaById('meridian'), port = arenaById('relay')
  const island = port.obstacles[1], ramp = port.ramps[0]
  const wall = island.x - island.w / 2, side = ramp.x - ramp.w / 2
  for (const [arena, x, z, edge] of [
    [rail, rail.half - PHYSICS.radius, 0, rail.half],
    [port, wall - PHYSICS.radius, island.z, wall],
    [port, side - .01, ramp.z + 4, side],
  ]) {
    const focus = { x, y, z }
    for (const level of [height, CAMERA.chaseFloor]) {
      const eye = { x: x + horizontal * Math.sin(CAMERA.chaseYawOffset), y: level,
        z: z - horizontal * Math.cos(CAMERA.chaseYawOffset) }
      const desired = { ...eye }
      camera.reset()
      camera.resolve(arena, focus, eye, margin, 1 / 60)
      assert.ok(Math.abs(eye.y - level) < .001 && z - eye.z > 4)
      if (arena === rail && level === height) assert.deepEqual(eye, desired)
      else assert.ok(eye.x <= edge - margin)
    }
  }
})
