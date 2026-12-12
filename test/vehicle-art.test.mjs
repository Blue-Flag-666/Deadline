import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { PHYSICS } from '../src/config/defaults.ts'

// The generated GLBs store tightly packed float positions in one BIN chunk.
function model(name) {
  const file = readFileSync(new URL('../public/art/models/' + name + '.glb', import.meta.url))
  const end = 20 + file.readUInt32LE(12)
  const gltf = JSON.parse(file.subarray(20, end))
  function attribute(node, name) {
    const primitive = gltf.meshes[node.mesh].primitives[0]
    const accessor = gltf.accessors[primitive.attributes[name]]
    const view = gltf.bufferViews[accessor.bufferView]
    const ArrayType = accessor.componentType === 5121 ? Uint8Array : Float32Array
    assert.equal(accessor.componentType, name === 'JOINTS_0' ? 5121 : 5126)
    assert.equal(accessor.type, name === 'POSITION' ? 'VEC3' : 'VEC4')
    const offset = file.byteOffset + end + 8 + view.byteOffset + (accessor.byteOffset ?? 0)
    return new ArrayType(file.buffer, offset, (name === 'POSITION' ? 3 : 4) * accessor.count)
  }
  function indices(node) {
    const accessor = gltf.accessors[gltf.meshes[node.mesh].primitives[0].indices]
    const view = gltf.bufferViews[accessor.bufferView]
    const IndexArray = accessor.componentType === 5123 ? Uint16Array : Uint32Array
    return new IndexArray(file.buffer, file.byteOffset + end + 8 + view.byteOffset + (accessor.byteOffset ?? 0), accessor.count)
  }
  return { ...gltf, attribute, indices, positions: node => attribute(node, 'POSITION') }
}

test('each glove forms one connected surface from the palm through all fingers', () => {
  const rider = model('rider')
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
    assert.ok(!rider.nodes.some(n => n.name === 'wrist padding ' + side))
  }
})

test('Vector wheel assemblies stay hollow and clear of the fairing through a full revolution', () => {
  const bike = model('vector')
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
      assert.ok(radius > outerRadius + .005, name + ' has less than 5 mm clearance')
    }
  }
})

test('steering hardware clears the fairing throughout the turn', () => {
  const bike = model('vector')
  const pivot = bike.nodes.find(n => n.name === 'steering_pivot')
  const parts = pivot.children.map(id => bike.nodes[id])
  const socket = bike.nodes.find(n => n.name === 'steering socket')
  assert.ok(socket && !parts.includes(socket))
  const roots = parts.find(n => n.name === 'bar roots')
  assert.ok(roots)
  const insert = bike.positions(socket)
  const deck = insert[1]
  for (let i = 1; i < insert.length; i += 3) assert.equal(insert[i], deck)

  // Bound each longitudinal strip by the highest corner of any fairing
  // triangle crossing it, even if the bar is off to one side.
  const fairing = bike.nodes.find(n => n.name === 'woven carbon fairing')
  const shell = bike.positions(fairing), indices = bike.indices(fairing)
  const roof = new Map()
  const strip = z => Math.floor(z / .005)
  for (let i = 0; i < indices.length; i += 3) {
    const corners = [indices[i], indices[i + 1], indices[i + 2]]
    const bins = corners.map(j => strip(shell[j * 3 + 2]))
    const height = Math.max(...corners.map(j => shell[j * 3 + 1]))
    for (let bin = Math.min(...bins); bin <= Math.max(...bins); bin++) {
      roof.set(bin, Math.max(roof.get(bin) ?? -Infinity, height))
    }
  }
  for (const part of parts.filter(n => n.mesh !== undefined)) {
    const points = bike.positions(part)
    let gap = Infinity
    for (let turn = -17; turn <= 17; turn++) {
      const c = Math.cos(turn * .02), s = Math.sin(turn * .02)
      for (let i = 0; i < points.length; i += 3) {
        const x = points[i] + part.translation[0]
        const y = points[i + 1] + part.translation[1] + pivot.translation[1]
        const z = points[i + 2] + part.translation[2]
        const height = roof.get(strip(pivot.translation[2] + z * c - x * s))
        if (height !== undefined) gap = Math.min(gap, y - height)
      }
    }
    if (part === roots) {
      const bottom = Math.min(...points.filter((_, i) => i % 3 === 1))
      assert.ok(Math.abs(bottom + part.translation[1] + pivot.translation[1] - deck) < .0002)
    } else {
      assert.ok(gap > .003, part.name + ' clearance in metres: ' + gap)
    }
  }
})

test('both boot soles rest on the ridged foot pegs', () => {
  const bike = model('vector'), rider = model('rider')
  const pegs = bike.positions(bike.nodes.find(n => n.name === 'cockpit and foot pegs'))
  const soles = rider.positions(rider.nodes.find(n => n.name === 'sole and ankle protectors'))
  for (const side of [-1, 1]) {
    function contactHeights(points) {
      const heights = []
      for (let i = 0; i < points.length; i += 3) {
        const x = side * points[i]
        if (x > .215 && x < .25 && Math.abs(points[i + 2] + .206) < .002) heights.push(points[i + 1])
      }
      assert.ok(heights.length > 0)
      return heights
    }
    const gap = Math.min(...contactHeights(soles)) - Math.max(...contactHeights(pegs))
    assert.ok(Math.abs(gap) < .001, 'sole to foot peg gap in metres: ' + gap)
  }
})

test('both sleeves and their light strips follow the corresponding shoulder bones', () => {
  const rider = model('rider')
  for (const name of ['tailored racing suit', 'suit accent']) {
    const node = rider.nodes.find(n => n.name === name)
    const bones = rider.skins[node.skin].joints.map(id => rider.nodes[id].name)
    const joints = rider.attribute(node, 'JOINTS_0')
    const weights = rider.attribute(node, 'WEIGHTS_0')
    const positions = rider.positions(node)
    assert.equal(joints.length, weights.length)
    assert.equal(positions.length / 3, weights.length / 4)
    const driven = new Set()
    for (let i = 0; i < weights.length; i += 4) {
      let sum = 0
      for (let j = i; j < i + 4; j++) {
        assert.ok(weights[j] >= 0 && weights[j] <= 1)
        assert.ok(joints[j] < bones.length)
        sum += weights[j]
        if (weights[j] > .99 && bones[joints[j]].startsWith('rider_shoulder_')) {
          const side = positions[i / 4 * 3] > 0 ? 'left' : 'right'
          assert.equal(bones[joints[j]], 'rider_shoulder_' + side)
          driven.add(side)
        }
      }
      assert.ok(Math.abs(sum - 1) < 1e-6)
    }
    assert.equal(driven.size, 2)
  }
})

test('the back stays matte between the two light strips', () => {
  const rider = model('rider')
  const suit = rider.nodes.find(n => n.name === 'tailored racing suit')
  const surface = rider.meshes[suit.mesh].primitives[0]
  assert.equal(rider.materials[surface.material].pbrMetallicRoughness.baseColorTexture, undefined)
  const inserts = rider.positions(rider.nodes.find(n => n.name === 'perforated leather inserts'))
  for (let i = 1; i < inserts.length; i += 3) {
    assert.ok(inserts[i] < .5, 'perforated panel extends above the thighs')
  }
})

test('the matte shell, visor and team lights hide together in first person', () => {
  const rider = model('rider')
  const head = rider.nodes.find(node => node.name === 'driver_head')
  const parts = head.children.map(id => rider.nodes[id]).filter(node => node.mesh !== undefined)
  const finishes = parts.map(node => rider.materials[rider.meshes[node.mesh].primitives[0].material])
  const roughness = name => finishes.find(m => m.name === name).pbrMetallicRoughness.roughnessFactor
  assert.ok(roughness('shell') >= .7)
  assert.ok(roughness('visor') < .25)
  assert.ok(parts.some(node => node.name === 'helmet accent'))
  assert.ok(rider.nodes.filter(node => /helmet|visor|chin/i.test(node.name)).every(node => parts.includes(node)))
})
