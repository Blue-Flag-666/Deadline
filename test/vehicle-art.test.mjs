import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { PHYSICS } from '../src/config/defaults.ts'

// Generated models store tightly packed attributes in one GLB binary chunk.
function model(name) {
  const file = readFileSync(new URL('../public/art/models/' + name + '.glb', import.meta.url))
  const end = 20 + file.readUInt32LE(12)
  const gltf = JSON.parse(file.subarray(20, end))
  function data(index) {
    const accessor = gltf.accessors[index]
    const ArrayType = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }[accessor.componentType]
    const size = { SCALAR: 1, VEC3: 3, VEC4: 4 }[accessor.type]
    const view = gltf.bufferViews[accessor.bufferView]
    const offset = file.byteOffset + end + 8 + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0)
    return new ArrayType(file.buffer, offset, size * accessor.count)
  }
  const primitive = node => gltf.meshes[node.mesh].primitives[0]
  return {
    nodes: gltf.nodes,
    bones: node => gltf.skins[node.skin].joints.map(id => gltf.nodes[id].name),
    attribute: (node, name) => data(primitive(node).attributes[name]),
    positions: node => data(primitive(node).attributes.POSITION),
    indices: node => data(primitive(node).indices),
  }
}

const bike = model('vector')
const rider = model('rider')

test('the bike exposes its camera and steering nodes and matches the simulated trail origin', () => {
  for (const name of ['camera_first', 'steering_pivot', 'grip_left', 'grip_right']) {
    assert.ok(bike.nodes.some(node => node.name === name), name)
  }
  const anchor = bike.nodes.find(node => node.name === 'trail_origin')
  assert.deepEqual(anchor.translation, [0, PHYSICS.trailAnchor.y, PHYSICS.trailAnchor.z])
})

test('first person can hide the entire helmet without leaving the visor behind', () => {
  const head = rider.nodes.find(node => node.name === 'driver_head')
  const parts = rider.nodes.filter(node => /helmet|visor|chin/i.test(node.name))
  assert.ok(parts.some(node => /visor/i.test(node.name)))
  for (const part of parts) assert.ok(head.children.includes(rider.nodes.indexOf(part)), part.name)
})

test('the suit and its lights are bound to the correct shoulder on each side', () => {
  for (const name of ['tailored racing suit', 'suit accent']) {
    const node = rider.nodes.find(n => n.name === name)
    const bones = rider.bones(node)
    const joints = rider.attribute(node, 'JOINTS_0')
    const weights = rider.attribute(node, 'WEIGHTS_0')
    const positions = rider.positions(node)
    const sides = new Set()
    for (let i = 0; i < weights.length; i++) {
      if (weights[i] <= .5 || !bones[joints[i]].startsWith('rider_shoulder_')) continue
      const side = positions[Math.floor(i / 4) * 3] > 0 ? 'left' : 'right'
      assert.equal(bones[joints[i]], 'rider_shoulder_' + side, name)
      sides.add(side)
    }
    assert.equal(sides.size, 2, name)
  }
})

test('each glove forms one connected surface from the palm through all fingers', () => {
  for (const side of ['left', 'right']) {
    const glove = rider.nodes.find(n => n.name === 'racing glove ' + side)
    const indices = rider.indices(glove)
    const parent = Array.from({ length: rider.positions(glove).length / 3 }, (_, i) => i)
    function root(i) {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]]
      return i
    }
    for (let i = 0; i < indices.length; i += 3) {
      const a = root(indices[i])
      parent[root(indices[i + 1])] = a
      parent[root(indices[i + 2])] = a
    }
    assert.equal(new Set(parent.map(root)).size, 1, side)
  }
})

test('Vector wheel assemblies stay hollow and clear of the fairing through a full revolution', () => {
  const fairing = bike.positions(bike.nodes.find(n => n.name === 'woven carbon fairing'))
  for (const name of ['front_wheel', 'rear_wheel']) {
    const [, y, z] = bike.nodes.find(n => n.name === name).translation
    let outerRadius = 0
    for (const node of bike.nodes.filter(n => n.name === name || n.name.startsWith(name + ' '))) {
      const points = bike.positions(node)
      for (let i = 0; i < points.length; i += 3) {
        const radius = Math.hypot(points[i + 1], points[i + 2])
        assert.ok(radius > .25, node.name + ' intrudes into the opening')
        outerRadius = Math.max(outerRadius, radius)
      }
    }
    assert.ok(Math.abs(PHYSICS.halfHeight + y - outerRadius) < .001, name + ' misses the floor')
    // Check against the swept outer cylinder, independent of the current tire angle.
    for (let i = 0; i < fairing.length; i += 3) {
      const radius = Math.hypot(fairing[i + 1] - y, fairing[i + 2] - z)
      assert.ok(radius > outerRadius, name + ' intersects the fairing')
    }
  }
})
