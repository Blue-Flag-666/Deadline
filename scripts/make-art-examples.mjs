import { gloveField, suitField, suitMesh } from './racing-suit.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { deflateSync } from 'node:zlib'
import { PHYSICS } from '../src/config/defaults.ts'
import { ARENAS } from '../src/shared/maps.ts'

const directory = new URL('../public/art/', import.meta.url)
const trailOrigin = [0, PHYSICS.trailAnchor.y, PHYSICS.trailAnchor.z]
await mkdir(new URL('examples/', directory), { recursive: true })
await mkdir(new URL('models/', directory), { recursive: true })

const palettes = {
  graphite: [0.035, 0.057, 0.085], pearl: [0.35, 0.49, 0.6], dark: [0.013, 0.019, 0.024],
  accent: [0.08, .65, .84], violet: [.24, .1, .66], gold: [.78, .37, .045],
  carbon: [.27, .272, .276], black: [.016, .016, .017], gunmetal: [.083, .089, .099],
  rubber: [.009, .010, .011], lens: [.56, .81, .94],
  shell: [.009, .011, .014], seal: [.003, .004, .005],
  suit: [.018, .023, .033], weave: [.019, .025, .037], visor: [.022, .074, .093],
}

function surfaceTexture(finish) {
  const size = 64
  const pixels = Buffer.alloc((size + 1) * size)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {

    if (finish === 'weave') {
      // Offset each perforation row by half a pitch, with fine leather grain.
      const dx = (x + 4 * Math.floor(y / 8)) % 8 - 3.5
      const dy = y % 8 - 3.5
      const pit = Math.max(0, Math.min(1, 2.25 - Math.hypot(dx, dy)))
      const grain = Math.sin(35 * x + 43 * y + x * y) * 6
      pixels[y * (size + 1) + x + 1] = Math.round(208 + grain - pit * 106)
      continue
    }
    const strand = (Math.floor(x / 8) + Math.floor(y / 8)) % 4
    const across = (strand < 2 ? x : y) % 8
    const fibre = 19 * Math.sin(Math.PI * (across + .5) / 8)
    pixels[y * (size + 1) + x + 1] = Math.round((strand < 2 ? 79 : 70) + fibre * .76 + (across % 2) * 3)
  }
  function chunk(type, data) {
    const header = Buffer.alloc(8), tail = Buffer.alloc(4)
    header.writeUInt32BE(data.length)
    header.write(type, 4, 'ascii')
    let crc = -1
    for (const byte of Buffer.concat([header.subarray(4), data])) {
      crc ^= byte
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    }
    tail.writeUInt32BE((crc ^ -1) >>> 0)
    return Buffer.concat([header, data, tail])
  }
  const dimensions = Buffer.alloc(13)
  dimensions.writeUInt32BE(size, 0)
  dimensions.writeUInt32BE(size, 4)
  dimensions[8] = 8
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', dimensions),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))])
}

function asset() {
  const json = { asset: { version: '2.0', generator: 'Deadline art examples' }, scene: 0, scenes: [{ nodes: [] }],
    nodes: [], meshes: [], materials: [], accessors: [], bufferViews: [], buffers: [] }
  const segments = []
  let length = 0
  function embedTexture(bytes) {
    const data = Buffer.alloc(Math.ceil(bytes.length / 4) * 4)
    bytes.copy(data)
    const bufferView = json.bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length }) - 1
    segments.push(data)
    length += data.length
    const source = (json.images ??= []).push({ bufferView, mimeType: 'image/png' }) - 1
    json.samplers ??= [{ minFilter: 9987, magFilter: 9729 }]
    const index = (json.textures ??= []).push({ source, sampler: 0 }) - 1
    return { index }
  }
  function accessor(values, size) {
    const buf = Buffer.alloc(values.length * 4)
    const min = Array(size).fill(Infinity), max = Array(size).fill(-Infinity)
    values.forEach((value, index) => {
      buf.writeFloatLE(value, index * 4)
      min[index % size] = Math.min(min[index % size], value)
      max[index % size] = Math.max(max[index % size], value)
    })
    const view = json.bufferViews.push({ buffer: 0, byteOffset: length, byteLength: buf.length, target: 34962 }) - 1
    length += buf.length
    segments.push(buf)
    return json.accessors.push({ bufferView: view, componentType: 5126, count: values.length / size, type: 'VEC' + size, min, max }) - 1
  }
  function material(name) {
    let index = json.materials.findIndex(m => m.name === name)
    if (index !== -1) return index
    const color = palettes[name]
    index = json.materials.push({ name, pbrMetallicRoughness: { baseColorFactor: [...color, 1],
      ...(['carbon', 'weave'].includes(name) ? { baseColorTexture: embedTexture(surfaceTexture(name)) } : {}),
      metallicFactor: { shell: 0, seal: 0, dark: 0, rubber: 0, suit: 0, weave: 0, visor: .55, black: .13, gunmetal: .54 }[name] ?? .25,
      roughnessFactor: { shell: .78, seal: .95, rubber: .86, suit: .68, weave: .83, visor: .115, carbon: .39, black: .61, gunmetal: .33, lens: .25 }[name] ?? .47 },
      doubleSided: true, emissiveFactor: ['accent', 'violet', 'gold', 'lens'].includes(name) ? color : [0, 0, 0] }) - 1
    return index
  }
  const rh = ([x, y, z]) => [-x, y, z]
  function node(name, position, mesh, parent) {
    const index = json.nodes.push({ name, translation: rh(position), ...(mesh !== undefined ? { mesh } : {}) }) - 1
    const children = parent === undefined ? json.scenes[0].nodes : (json.nodes[parent].children ??= [])
    children.push(index)
    return index
  }
  function rig(parent, joints, weightAt) {
    const skeleton = node('suit_root', [0, 0, 0], undefined, parent)
    const bones = [skeleton, ...joints.map(name => node(name, [0, 0, 0], undefined, skeleton))]
    // All joints are identity in the bind pose (glTF defaults to identity inverse binds).
    const index = (json.skins ??= []).push({ skeleton, joints: bones }) - 1
    return { index, weightAt }
  }
  function indexedShape(name, position, surfaces, finish, parent, rigging) {
    const positions = [], normals = [], uv = [], indices = [], colors = []
    for (const surface of surfaces) {
      const base = positions.length / 3
      for (const point of surface.positions) positions.push(...rh(point))
      for (const normal of surface.normals) normals.push(...rh(normal))
      if (finish === 'carbon' || finish === 'weave') uv.push(...surface.uv)
      if (surface.shading) for (const shade of surface.shading) colors.push(shade, shade, shade)
      for (const [a, b, c] of surface.triangles) indices.push(base + a, base + c, base + b)
    }
    const attributes = { POSITION: accessor(positions, 3), NORMAL: accessor(normals, 3) }
    if (rigging) {
      const count = positions.length / 3
      const joints = Buffer.alloc(count * 4), weights = []
      for (let i = 0; i < count; i++) {
        const [joint, amount] = rigging.weightAt(-positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2])
        joints[i * 4 + 1] = joint
        weights.push(1 - amount, amount, 0, 0)
      }
      const bufferView = json.bufferViews.push({ buffer: 0, byteOffset: length, byteLength: joints.length, target: 34962 }) - 1
      segments.push(joints)
      length += joints.length
      attributes.JOINTS_0 = json.accessors.push({ bufferView, componentType: 5121, count, type: 'VEC4' }) - 1
      attributes.WEIGHTS_0 = accessor(weights, 4)
    }
    if (colors.length) {
      if (colors.length !== positions.length) throw new Error('Incomplete shading on ' + name)
      attributes.COLOR_0 = accessor(colors, 3)
    }
    if (uv.length) attributes.TEXCOORD_0 = accessor(uv, 2)
    const byteLength = indices.length * 2
    const data = Buffer.alloc(Math.ceil(byteLength / 4) * 4)
    indices.forEach((index, offset) => data.writeUInt16LE(index, offset * 2))
    const bufferView = json.bufferViews.push({ buffer: 0, byteOffset: length, byteLength, target: 34963 }) - 1
    segments.push(data)
    length += data.length
    const index = json.accessors.push({ bufferView, componentType: 5123, type: 'SCALAR', count: indices.length }) - 1
    const mesh = json.meshes.push({ name, primitives: [{ attributes, indices: index, material: material(finish) }] }) - 1
    const id = node(name, position, mesh, parent)
    if (rigging) json.nodes[id].skin = rigging.index
  }
  function shape(name, position, triangles, finish) {
    const positions = [], normals = []
    for (const [first, second, third] of triangles) {
      const a = rh(first), b = rh(third), c = rh(second)
      const u = b.map((v, i) => v - a[i]), v = c.map((value, i) => value - a[i])
      const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
      const magnitude = Math.hypot(...normal)
      if (magnitude < .00001) continue
      const n = normal.map(value => value / magnitude)
      positions.push(...a, ...b, ...c)
      normals.push(...n, ...n, ...n)
    }
    const attributes = { POSITION: accessor(positions, 3), NORMAL: accessor(normals, 3) }
    const mesh = json.meshes.push({ name, primitives: [{ attributes, material: material(finish) }] }) - 1
    node(name, position, mesh)
  }
  async function save(name) {
    json.buffers = [{ byteLength: length }]
    const plain = Buffer.from(JSON.stringify(json))
    const padded = Buffer.alloc(Math.ceil(plain.length / 4) * 4, 32)
    plain.copy(padded)
    const headers = Buffer.alloc(28)
    headers.writeUInt32LE(0x46546c67)
    headers.writeUInt32LE(2, 4)
    headers.writeUInt32LE(28 + padded.length + length, 8)
    headers.writeUInt32LE(padded.length, 12)
    headers.writeUInt32LE(0x4e4f534a, 16)
    headers.writeUInt32LE(length, 20)
    headers.writeUInt32LE(0x004e4942, 24)
    await writeFile(new URL(name, directory), Buffer.concat([headers.subarray(0, 20), padded, headers.subarray(20), ...segments]))
  }
  return { node, shape, indexedShape, rig, save }
}
function loft(slices, sections = 12, axis = 'z') {
  const rows = slices.map(([offset, r, height, center]) => Array.from({ length: sections }, (_, i) => {
    const th = i * Math.PI * 2 / sections
    const x = Math.cos(th) * r
    const y = Math.sin(th) * height + center
    return axis === 'z' ? [x, y, offset] : [offset, y, -x]
  }))
  const faces = []
  for (let i = 1; i < rows.length; i++) {
    for (let k = 0; k < sections; k++) {
      const j = (k + 1) % sections
      faces.push([rows[i - 1][k], rows[i][k], rows[i - 1][j]], [rows[i - 1][j], rows[i][k], rows[i][j]])
    }
  }
  return faces
}
function box(w, h, d) {
  const vertices = [[-w, -h, -d], [w, -h, -d], [w, h, -d], [-w, h, -d],
    [-w, -h, d], [w, -h, d], [w, h, d], [-w, h, d]].map(point => point.map(x => x / 2))
  const surfaces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 4, 7, 3], [1, 2, 6, 5], [0, 1, 5, 4], [3, 7, 6, 2]]
  return surfaces.flatMap(([a, b, c, d]) => [[vertices[a], vertices[b], vertices[c]], [vertices[a], vertices[c], vertices[d]]])
}
function translated(faces, [x, y, z]) {
  return faces.map(face => face.map(([vx, vy, vz]) => [vx + x, vy + y, vz + z]))
}
const sides = [-1, 1]
const bike = asset()
bike.shape('outer shell', [0, 0, 0],
  loft([[-1.03, 0, 0, .08], [-.9, .24, .12, .13], [-.50, .34, .19, .1], [.1, .37, .28, .16], [.51, .30, .2, .2],
    [.9, .2, .13, .28], [1.04, 0, 0, .23]]), 'pearl')
bike.shape('saddle', [0, .36, -.31], loft([[-.47, 0, 0, .01], [-.39, .22, .07, 0], [.21, .23, .06, 0], [.36, 0, 0, -.04]]), 'dark')
bike.shape('handlebar', [0, .53, .62], box(.77, .055, .095), 'graphite')
bike.shape('body glow', [0, 0, 0], [
  ...translated(box(.25, .065, .075), [0, .285, .966]),
  ...sides.flatMap(side => translated(loft([[-.63, 0, 0, 0], [-.52, .021, .033, .04],
    [.41, .025, .036, 0], [.64, 0, 0, .06]], 8), [side * .333, .1, -.17])),
], 'accent')
bike.node('camera_first', [0, .8, .34])
bike.node('trail_origin', trailOrigin)
for (const [name, z] of [['front_wheel', .86], ['rear_wheel', -.87]]) {
  bike.shape(name, [0, -.083, z], loft([[-.17, 0, 0, 0], [-.164, .36, .36, 0], [-.11, .43, .43, 0],
    [.11, .43, .43, 0], [.164, .36, .36, 0], [.17, 0, 0, 0]], 32, 'x'), 'dark')
  const perimeter = loft([[-.006, .322, .322, 0], [0, .36, .36, 0], [.007, .322, .322, 0]], 32, 'x')
  const axle = loft([[-.01, 0, 0, 0], [0, .13, .13, 0], [.025, .13, .13, 0], [.035, 0, 0, 0]], 20, 'x')
  bike.shape(name + ' perimeter glow', [0, -.083, z], sides.flatMap(side => translated(perimeter, [side * .169, 0, 0])), 'accent')
  bike.shape(name + ' axle', [0, -.083, z], sides.flatMap(side => translated(axle, [side * .174, 0, 0])), 'pearl')
}
bike.shape('wing accent', [0, 0, 0], sides.flatMap(side => translated(box(.075, .11, .72), [side * .39, .11, -.47])), 'accent')
await bike.save('examples/ion-bike.glb')

// Interpolate the measured profiles along the bike before building the skin.
function sampleProfiles(controls, subdivisions) {
  const samples = []
  for (let i = 0; i < controls.length - 1; i++) {
    const current = controls[i], next = controls[i + 1]
    const before = controls[Math.max(0, i - 1)], after = controls[Math.min(controls.length - 1, i + 2)]
    for (let step = 0; step < subdivisions; step++) {
      const t = step / subdivisions
      const t2 = t * t, t3 = t2 * t
      samples.push(current.map((start, k) => {
        const end = next[k]
        if (k === 0) return start + (end - start) * t
        const m0 = (end - before[k]) * .5, m1 = (after[k] - start) * .5
        return (2 * t3 - 3 * t2 + 1) * start + (t3 - 2 * t2 + t) * m0
          + (-2 * t3 + 3 * t2) * end + (t3 - t2) * m1
      }))
    }
  }
  samples.push(controls.at(-1))
  return samples
}

function skin(rows, columns, pointAt, { axis = 'z', closed = true, weave = 1.4 } = {}) {
  const positions = [], normals = [], uv = [], triangles = []
  const stride = columns + 1
  for (let j = 0; j < rows.length; j++) for (let k = 0; k <= columns; k++) {
    const point = pointAt(rows[j], closed ? k % columns / columns : k / columns, j)
    positions.push(point)
    uv.push(rows[j][0] / .068, k / columns * weave / .068)
  }
  const poles = rows.map((_, j) => closed
    && positions[j * stride].every((v, i) => v === positions[j * stride + columns / 2][i]))
  for (let j = 0; j < rows.length; j++) for (let k = 0; k <= columns; k++) {
    const index = j * stride + k
    if (poles[j]) {
      const sign = j === 0 ? -1 : 1
      normals.push(axis === 'x' ? [sign, 0, 0] : [0, 0, sign])
    } else {
      const left = closed ? (k + columns - 1) % columns : Math.max(k - 1, 0)
      const right = closed ? (k + 1) % columns : Math.min(k + 1, columns)
      const along = positions[Math.min(j + 1, rows.length - 1) * stride + k]
      const back = positions[Math.max(j - 1, 0) * stride + k]
      const [ax, ay, az] = positions[j * stride + right].map((v, i) => v - positions[j * stride + left][i])
      const [bx, by, bz] = along.map((v, i) => v - back[i])
      const normal = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx]
      normals.push(normal.map(v => v / Math.hypot(...normal)))
    }
    if (j === rows.length - 1 || k === columns) continue
    if (!poles[j]) triangles.push([index, index + 1, index + stride])
    if (!poles[j + 1]) triangles.push([index + 1, index + stride + 1, index + stride])
  }
  return { positions, normals, uv, triangles }
}

const tau = Math.PI * 2
function hullPoint([z, width, belly, roof], angle, padding = 0) {
  const sin = Math.sin(angle), cos = Math.cos(angle)
  const x = Math.sign(sin) * Math.abs(sin) ** .85 * (width + padding)
  const y = (belly + roof) / 2 - Math.sign(cos) * Math.abs(cos) ** .88 * ((roof - belly) / 2 + padding)
  return [x, y, z]
}

function bodySurface(profiles, columns = 40) {
  return skin(profiles, columns, (row, phase) => hullPoint(row, phase * tau))
}

// The lenses follow the carbon skin, with rounded ends cut into the contour.
function contour(profiles, start, end, angle, breadth, lift = .009, columns = 4, pointAt = hullPoint) {
  const rows = profiles.filter(([z]) => z >= start && z <= end)
  const first = rows[0][0], last = rows.at(-1)[0]
  return skin(rows, columns, (row, phase) => {
    const distance = Math.min(row[0] - first, last - row[0])
    const taper = Math.sqrt(Math.max(.025, Math.min(1, distance / .07)))
    const center = typeof angle === 'function' ? angle(row[0]) : angle
    return pointAt(row, center + (phase - .5) * breadth * taper, lift)
  }, { closed: false })
}

function turnedSurface(profiles, columns = 48, subdivisions = 2) {
  return skin(sampleProfiles(profiles, subdivisions), columns, ([x, r], phase) => {
    const radius = Math.max(0, r)
    return [x, -radius * Math.cos(phase * tau), -radius * Math.sin(phase * tau)]
  }, { axis: 'x' })
}

function tireSurface(width) {
  const profile = [[-width, .334], [-width + .009, .373], [-width + .037, .409], [-width + .069, .426], [0, .430],
    [width - .069, .426], [width - .037, .409], [width - .009, .373], [width, .334]]
  return skin(sampleProfiles(profile, 2), 80, ([x, r], phase) => {
    const angle = phase * tau
    const shoulder = Math.sin(Math.PI * Math.abs(x) / width) ** 2
    const notch = Math.max(0, 1 - Math.abs(Math.sin(9 * angle + Math.abs(x) * 37)) * 2.35)
    const radius = r - .0045 * shoulder * notch
    return [x, -radius * Math.cos(angle), -radius * Math.sin(angle)]
  }, { axis: 'x' })
}

function placed(surface, [x, y, z]) {
  return { ...surface, positions: surface.positions.map(([px, py, pz]) => [px + x, py + y, pz + z]) }
}

function tube(start, end, radius, sections = 16) {
  const length = Math.hypot(...end.map((v, axis) => v - start[axis]))
  const cap = Math.min(radius, length / 4)
  return machined(start, end, [[0, 0], [cap * .38 / length, radius * .77], [cap / length, radius],
    [1 - cap / length, radius], [1 - cap * .38 / length, radius * .77], [1, 0]], sections)
}

// Lathe a section profile around the line between two mounting points.
function machined(start, end, profile, sections = 32) {
  const delta = end.map((value, axis) => value - start[axis])
  const length = Math.hypot(...delta)
  const [dx, dy, dz] = delta.map(value => value / length)
  const horizontal = Math.hypot(dx, dz)
  const tx = -dz / horizontal, tz = dx / horizontal
  const orient = ([x, y, z]) => [dx * x - tz * dy * y + tx * z,
    dy * x + horizontal * y, dz * x + tx * dy * y + tz * z]
  const surface = turnedSurface(profile.map(([t, radius]) => [length * t, radius]), sections, 1)
  return { ...surface, positions: surface.positions.map(point => orient(point).map((value, axis) => value + start[axis])),
    normals: surface.normals.map(orient) }
}

// Cross-sections follow the curve of the limb, with separate fabric thickness and width.
function limb(sections, columns = 16, subdivisions = 2, piping) {
  const profiles = sampleProfiles(sections.map(([t, center, width, depth]) => [t, ...center, width, depth]), subdivisions)
  const frames = profiles.map((_, index) => {
    const previous = profiles[Math.max(0, index - 1)]
    const next = profiles[Math.min(profiles.length - 1, index + 1)]
    const delta = next.slice(1, 4).map((value, axis) => value - previous[axis + 1])
    const length = Math.hypot(...delta)
    const [dx, dy, dz] = delta.map(value => value / length)
    const acrossLength = Math.hypot(dy, dz)
    return { forward: [dx, dy, dz], across: [acrossLength, -dx * dy / acrossLength, -dx * dz / acrossLength],
      up: [0, dz / acrossLength, -dy / acrossLength] }
  })
  const [from, to] = piping?.range ?? [0, 1]
  const begin = profiles.findIndex(([t]) => t >= from)
  const end = profiles.findLastIndex(([t]) => t <= to)
  const surface = skin(profiles.slice(begin, end + 1), columns, ([t, x, y, z, width, depth], phase, row) => {
    const index = begin + row
    const { across, up } = frames[index]
    const progress = row / (end - begin)
    const taper = piping?.range ? .76 + .24 * Math.sin(progress * Math.PI)
      : Math.max(.05, Math.min(1, t * 10, (1 - t) * 12))
    const angle = piping ? piping.angle + (phase - .5) * piping.width * taper : phase * tau
    const bevel = piping?.range ? .2 + .8 * Math.sin(progress * Math.PI) ** .55 * Math.sin(phase * Math.PI) ** .5 : 1
    const lift = piping ? (piping.lift ?? .006) * bevel : 0
    const a = Math.sin(angle) * (Math.max(0, width) + lift), b = -Math.cos(angle) * (Math.max(0, depth) + lift)
    return [x, y, z].map((value, axis) => value + across[axis] * a + up[axis] * b)
  }, { closed: !piping })
  if (piping) return surface
  for (const [index, sign] of [[0, -1], [frames.length - 1, 1]]) {
    const normal = frames[index].forward.map(value => value * sign)
    const start = index * (columns + 1)
    surface.normals.fill(normal, start, start + columns + 1)
  }
  return surface
}

const vector = asset()
const frontZ = .99, rearZ = -.87
const hull = sampleProfiles([
  [-.942, 0, .424, .424], [-.902, .089, .393, .443], [-.807, .148, .37, .446], [-.697, .157, .338, .418],
  [-.53, .163, .214, .385], [-.35, .158, .096, .353], [-.151, .178, .05, .387],
  [.064, .214, .035, .45], [.256, .237, .046, .495], [.401, .222, .093, .471],
  [.548, .187, .163, .438], [.668, .151, .253, .415], [.772, .107, .322, .408],
  [.82, .061, .344, .402], [.835, 0, .371, .371],
], 6)
const keel = sampleProfiles([
  [-.496, 0, .181, .181], [-.446, .063, .107, .24], [-.354, .093, .039, .236],
  [-.229, .105, -.013, .213], [-.044, .119, -.055, .186], [.155, .131, -.068, .183],
  [.306, .127, -.058, .208], [.425, .112, -.009, .232], [.507, .093, .071, .269],
  [.592, .069, .18, .298], [.671, 0, .31, .31],
], 6)
const saddle = sampleProfiles([[-.737, 0, .407, .407], [-.667, .097, .373, .423], [-.543, .151, .349, .422],
  [-.39, .158, .339, .411], [-.24, .131, .347, .413], [-.14, .090, .368, .416], [-.09, 0, .409, .409]], 5)

const gripStarts = sides.map(side => [side * .222, .527, .701])
const gripEnds = sides.map(side => [side * .402, .527, .649])
const steeringCenter = [0, .453, .671]
const steering = vector.node('steering_pivot', steeringCenter)
const underSteering = point => point.map((value, axis) => value - steeringCenter[axis])

// Ease the crown into a level seat under the two swept sockets. Keeping
// the carbon between them avoids a separate steering cap over the tank.
const deckY = .415
function fairingPoint(row, angle, lift = 0) {
  const point = hullPoint(row, angle)
  const radius = Math.hypot(point[0], point[2] - steeringCenter[2])
  if (radius < .135 && Math.cos(angle) < 0) {
    const t = Math.max(0, (radius - .083) / .052)
    const blend = (1 - t * t * (3 - 2 * t)) * Math.min(1, -Math.cos(angle) * 1.6)
    const raised = hullPoint(row, angle, lift)
    raised[1] += blend * (deckY + lift - raised[1])
    return raised
  }
  return hullPoint(row, angle, lift)
}
const fairing = skin(hull, 64, (row, phase) => fairingPoint(row, phase * tau))
vector.indexedShape('woven carbon fairing', [0, 0, 0], [fairing, bodySurface(keel, 40)], 'carbon')
vector.indexedShape('seat and recessed channels', [0, 0, 0], [
  bodySurface(saddle, 32),
  ...sides.map(side => contour(hull, -.48, .736, z => side * (1.62 + .38 * Math.sin(5 * z)), .33, .004, 8, fairingPoint)),
], 'black')
vector.indexedShape('cockpit and foot pegs', [0, 0, 0], [
  ...sides.flatMap(side => [
    tube([side * .044, .123, -.163], [side * .196, -.118, -.206], .023),
    tube([side * .174, -.118, -.206], [side * .297, -.118, -.206], .012, 24),
    ...Array.from({ length: 7 }, (_, i) => placed(
      turnedSurface([[-.004, .011], [-.003, .013], [.003, .013], [.004, .011]], 16, 1),
      [side * (.2 + i * .014), -.118, -.206])),
    contour(saddle, -.65, -.17, side * 2.16, .057, .003),
  ]),
], 'gunmetal')

vector.indexedShape('clip-on grips', underSteering([0, 0, 0]), gripStarts.map((start, i) =>
  machined(start, gripEnds[i], [
    [0, .02], [.15, .023], [.187, .024], [.215, .023], [.725, .023],
    ...Array.from({ length: 5 }, (_, j) => {
      const t = .735 + j * .028
      return [[t, .023], [t + .006, .0238], [t + .015, .0238], [t + .021, .023]]
    }).flat(), [.9, .023], [1, .019],
  ], 36)), 'rubber', steering)
const gripPoint = (i, t) => gripStarts[i].map((v, axis) => v + (gripEnds[i][axis] - v) * t)
// Flat rubber inserts cover the sweep of each bar over the stationary shell.
const socketRadius = .049
const socketRows = Array.from({ length: 41 }, (_, i) => [Math.PI * (i / 40 - .5)])
vector.indexedShape('steering socket', [0, 0, 0], sides.map(side =>
  skin(socketRows, 12, ([a], u) => {
    const angle = .89 * Math.sin(a)
    const radius = socketRadius + (.5 - u) * .055 * Math.max(.003, 1 - Math.sin(a) ** 4) ** .5
    return [side * radius * Math.cos(angle), deckY + .0007, steeringCenter[2] + side * radius * Math.sin(angle)]
  }, { closed: false })), 'black')
const stem = (side, t) => [side * (socketRadius + (.231 - socketRadius) * t), deckY + (.519 - deckY) * t, steeringCenter[2] + .026 * t]

const collar = [[0, .016], [.1, .021], [.24, .022], [.76, .022], [.9, .021], [1, .016]]
const switchFace = (side, t) => [side * .222, .545 + .014 * t, .681 - .018 * t]
// The foot starts flat on its insert, then bends into the inclined bar.
vector.indexedShape('bar roots', underSteering([0, 0, 0]), sides.map(side =>
  skin(sampleProfiles([
    [0, .0215, 0], [.022, .020, .035], [.08, .019, .25], [.14, .018, .56],
    [.20, .018, .9], [.23, .017, 1], [.24, .014, 1],
  ], 3), 40, ([t, radius, bend], u) => {
    const [x, y, z] = stem(side, t)
    const angle = bend * Math.atan2(.231 - socketRadius, .519 - deckY)
    const offset = radius * Math.cos(tau * u)
    return [x + side * offset * Math.cos(angle), y + .00065 - offset * Math.sin(angle),
      z - side * radius * Math.sin(tau * u)]
  })), 'black', steering)
vector.indexedShape('clip-on supports and levers', underSteering([0, 0, 0]), sides.flatMap((side, i) => [
  machined(stem(side, .218), stem(side, 1), [
    [0, .015], [.18, .015], [.5, .016],
    [.80, .018], [.85, .02], [.94, .022], [1, .02],
  ]),
  ...[.24, .85].map(t => machined(stem(side, t), stem(side, t + .03), collar)),
  machined(switchFace(side, .36), switchFace(side, .93), [
    [0, .013], [.3, .015], [.66, .015], [.85, .014], [1, .012],
  ]),
  machined(gripPoint(i, .989), gripPoint(i, 1.047), [
    [0, .02], [.55, .022], [.86, .021], [1, .018], [1, .014], [.72, .012], [.72, 0],
  ], 40),
  tube([side * .234, .508, .736], [side * .238, .51, .763], .017, 24),
  tube(gripPoint(i, .065), [side * .244, .505, .761], .011),
  limb([
    [0, [side * .232, .505, .765], 0, 0], [.12, [side * .245, .505, .761], .012, .012],
    [.43, [side * .302, .51, .744], .008, .008], [.76, [side * .368, .515, .73], .007, .007],
    [.91, [side * .389, .516, .724], .008, .008], [.97, [side * .4, .516, .716], .01, .01],
    [1, [side * .408, .516, .71], 0, 0],
  ], 14, 3),
  ...[.164, .87].map(t => machined(gripPoint(i, t), gripPoint(i, t + .05), [
    [0, .022], [.12, .025], [.3, .026], [.7, .026], [.88, .025], [1, .022],
  ], 40)),
]), 'gunmetal', steering)
vector.indexedShape('switch housings', underSteering([0, 0, 0]), sides.flatMap((side, i) => [
  tube([side * .235, .51, .751], [side * .239, .51, .766], .009, 6),
  machined(gripPoint(i, -.086), gripPoint(i, .186), [
    [0, 0], [0, .022], [.035, .029], [.1, .033], [.19, .036], [.39, .0375],
    [.74, .0375], [.85, .037], [.955, .034], [1, .029], [1, 0],
  ], 48),
  tube(gripPoint(i, .894), gripPoint(i, 1.03), .026, 40),
  machined(switchFace(side, .65), switchFace(side, 1), [
    [0, .0115], [.68, .0115], [.89, .0107], [1, .009], [1, 0],
  ]),
  machined(stem(side, .455), stem(side, .709), [
    [0, .016], [.07, .02], [.16, .022], [.84, .022], [.93, .02], [1, .016],
  ]),
  // The brake line follows the support into its lower collar.
  limb([
    [0, [side * .227, .505, .719], .0045, .0045],
    [.25, [side * .178, .484, .724], .0045, .0045],
    [.6, [side * .128, .454, .707], .0045, .0045],
    [1, [side * .103, .445, .679], .0045, .0045],
  ], 10, 4),
]), 'black', steering)
vector.indexedShape('switch accent', underSteering([0, 0, 0]), sides.flatMap((side, i) => [
  machined(gripPoint(i, .124), gripPoint(i, .144), [[0, .036], [.2, .038], [.8, .038], [1, .036]], 48),
  machined(gripPoint(i, .948), gripPoint(i, .967), [[0, .025], [.2, .0265], [.8, .0265], [1, .025]], 40),
  machined(stem(side, .622), stem(side, .632), [[0, .021], [.2, .0226], [.8, .0226], [1, .021]], 32),
  tube([side * .216, .559, .6625], [side * .228, .559, .6625], .00145, 12),
]), 'accent', steering)
vector.indexedShape('swept accent', [0, 0, 0], sides.flatMap(side => [
  contour(hull, -.889, .788, z => side * (1.83 + .38 * Math.sin(5 * z)), .155, .008, 6, fairingPoint),
  contour(hull, -.11, .709, z => side * (2.43 + .26 * Math.sin(5 * z - .5)), .085, .006, 4, fairingPoint),
  contour(keel, -.235, .6, z => side * (1.12 + .18 * Math.sin(5 * z)), .092, .006, 6),
]), 'accent')
vector.indexedShape('paired headlamp lenses', [0, 0, 0], sides.map(side =>
  contour(hull, .74, .826, side * 1.52, .23, .007, 6, fairingPoint)), 'lens')
vector.indexedShape('brake lens', [0, 0, 0], sides.map(side =>
  contour(hull, -.94, -.819, side * 1.09, .68, .008, 8)), 'lens')

vector.node('camera_first', [0, .8, .34])
vector.node('trail_origin', trailOrigin)
for (const [index, name] of ['grip_left', 'grip_right'].entries()) {
  const midpoint = gripStarts[index].map((coord, axis) => (coord + gripEnds[index][axis]) / 2)
  midpoint[1] += .030
  vector.node(name, underSteering(midpoint), undefined, steering)
  vector.node(name + '_end', underSteering(gripEnds[index]), undefined, steering)
}
for (const [name, z, width] of [['front_wheel', frontZ, .174], ['rear_wheel', rearZ, .208]]) {
  const at = [0, .433 - PHYSICS.halfHeight, z]
  vector.indexedShape(name, at, [tireSurface(width)], 'rubber')
  // Revolve a closed rim cross-section around an empty center.
  const lip = [[width, .336], [width + .012, .325], [width + .014, .299], [width + .008, .279],
    [width - .010, .273], [width - .023, .273], [width - .034, .261]]
  const mirroredLip = lip.toReversed().map(([x, radius]) => [-x, radius])
  vector.indexedShape(name + ' rim', at, [
    turnedSurface([[-width, .336], ...lip, ...mirroredLip], 80, 1),
  ], 'gunmetal')
  vector.indexedShape(name + ' glow', at, sides.flatMap(side => [
    placed(turnedSurface([[-.004, .275], [0, .276], [.004, .28], [.004, .303], [0, .307], [-.004, .308]], 80, 1),
      [side * (width + .017), 0, 0]),
    placed(turnedSurface([[-.002, .318], [.002, .319], [.002, .325], [-.002, .326]], 80, 1),
      [side * (width + .018), 0, 0]),
    turnedSurface([[-.082, .428], [-.075, .431], [-.047, .433], [-.040, .431]].map(([x, radius]) => [x * side, radius])
      .sort(([a], [b]) => a - b), 80, 1),
  ]), 'accent')
}
// A distant bike occupies about 60 pixels. Reuse the exact shell and wheel
// profiles but omit switchgear and bake the rotationally symmetric wheels.
const distantBike = vector.node('bike_low', [0, 0, 0])
const simpleHull = hull.filter((_, i) => !(i % 3))
const simpleKeel = keel.filter((_, i) => !(i % 3))
const wheelProfiles = [[frontZ, .174], [rearZ, .208]]
const axleY = .433 - PHYSICS.halfHeight
vector.indexedShape('distant chassis', [0, 0, 0], [
  bodySurface(simpleHull, 16), bodySurface(simpleKeel, 12),
  bodySurface(saddle.filter((_, i) => !(i % 5)), 10),
  ...sides.map((side, i) => tube(stem(side, 0), gripEnds[i], .026, 6)),
  ...wheelProfiles.map(([z, w]) => placed(turnedSurface([
    [-w, .333], [-w + .035, .407], [-.06, .43], [.06, .43], [w - .035, .407],
    [w, .333], [w + .008, .28], [w - .03, .262], [-w + .03, .262], [-w - .008, .28], [-w, .333],
  ], 24, 1), [0, axleY, z])),
], 'black', distantBike)
vector.indexedShape('distant accent', [0, 0, 0], sides.flatMap(side => [
  contour(simpleHull, -.89, .79, z => side * (1.83 + .38 * Math.sin(5 * z)), .22, .012, 2),
  contour(simpleKeel, -.25, .61, z => side * (1.12 + .18 * Math.sin(5 * z)), .14, .011, 2),
  ...wheelProfiles.flatMap(([z, w]) => [
    placed(turnedSurface([[-.005, .279], [.005, .307], [-.005, .328]], 24, 1), [side * (w + .016), axleY, z]),
    placed(turnedSurface([[-.024, .432], [.024, .432]], 24, 1), [side * .062, axleY, z]),
  ]),
]), 'accent', distantBike)
vector.indexedShape('distant headlamp lenses', [0, 0, 0], sides.map(side =>
  contour(hull, .74, .826, side * 1.52, .26, .009, 2)), 'lens', distantBike)
vector.indexedShape('distant brake lens', [0, 0, 0], sides.map(side =>
  contour(hull, -.94, -.819, side * 1.09, .68, .011, 2)), 'lens', distantBike)
await vector.save('models/vector.glb')

const rider = asset()
const detailedRider = rider.node('driver_full', [0, 0, 0])
const distantRider = rider.node('driver_low', [0, 0, 0])
const headOffset = [0, .79, .392]
const neckOffset = [0, .696, .318]
const neck = rider.node('driver_neck', neckOffset, undefined, detailedRider)
const head = rider.node('driver_head', headOffset.map((v, i) => v - neckOffset[i]), undefined, neck)
rider.node('driver_eye', [0, .072, -.137], undefined, head)

// Polar sections keep the dome round. Gather the lower rings towards the
// chin, then pitch the complete helmet (including all trim) as a rigid shell.
const helmet = Array.from({ length: 49 }, (_, i) => [Math.PI * i / 48])
function helmetPoint(t, a, lift = 0) {
  const jaw = Math.max(0, Math.cos(t))
  const radial = t === Math.PI ? 0 : Math.sin(t)
  const width = radial * (.143 + .031 * jaw + lift)
  const depth = radial * (.165 + .012 * jaw + lift)
  const y = -(.17 + lift) * Math.min(.84, Math.cos(t))
  const z = -.008 + .107 * Math.min(.84, jaw) ** 2 + Math.cos(a) * depth
  const pitch = .33
  return [Math.sin(a) * width, y * Math.cos(pitch) - z * Math.sin(pitch), z * Math.cos(pitch) + y * Math.sin(pitch)]
}
function helmetSurface(rows, columns) {
  const surface = skin(rows, columns, ([t], phase) => helmetPoint(t, phase * tau))
  const up = [0, Math.cos(.33), Math.sin(.33)]
  surface.normals.fill(up.map(v => -v), 0, columns + 1)
  surface.normals.fill(up, -columns - 1)
  return surface
}

const steps = n => Array.from({ length: n + 1 }, (_, i) => [i / n])
// Define both edges as offsets in radians so trim stays even at the temples.
function shield(lift, { inset = 0, brow = 0, cheek = 0 } = {}) {
  return skin(steps(80), brow || cheek ? 2 : 16, ([u], v) => {
    const a = (1 - 2 * u) * (1.51 + inset)
    const taper = Math.abs(a / 1.51) ** 3
    const lower = 1.01 + .54 * taper - inset
    const upper = 1.87 - .16 * taper + inset
    const start = brow ? upper - brow : lower
    const end = cheek ? lower + cheek : upper
    return helmetPoint(start + (end - start) * v, a, lift)
  }, { closed: false })
}
function helmetBand(start, end, arc, lift) {
  return skin(steps(72), 4, ([u], v) =>
    helmetPoint(start + (end - start) * v, (1 - 2 * u) * arc, lift), { closed: false })
}
const hinge = (side, profile) => placed(turnedSurface(profile, 32, 1), [side * .145, .013, -.009])

const elbow = side => [side * .268, .483, .331]
const leg = side => [
  [0, [side * .072, .499, -.412], 0, 0], [.085, [side * .099, .464, -.34], .084, .095],
  [.22, [side * .164, .395, -.180], .092, .099], [.36, [side * .214, .317, -.011], .075, .08],
  [.43, [side * .241, .298, .077], .068, .068], [.49, [side * .253, .281, .131], .062, .059],
  [.54, [side * .259, .235, .152], .062, .056], [.59, [side * .258, .191, .133], .06, .055],
  [.66, [side * .251, .156, .065], .053, .05], [.75, [side * .24, .124, -.04], .06, .059], [.84, [side * .226, .075, -.166], .049, .048],
  [.94, [side * .217, .010, -.283], .044, .046],
  [1, [side * .218, -.042, -.338], 0, 0],
]
const upperArm = side => [
  [0, [side * .112, .667, .117], 0, 0], [.16, [side * .169, .667, .161], .072, .075],
  [.30, [side * .203, .644, .193], .074, .076], [.52, [side * .235, .58, .231], .061, .065],
  [.78, [side * .257, .511, .289], .049, .054], [.92, elbow(side), .048, .049],
  [1, [side * .273, .478, .37], 0, 0],
]
const suit = suitField(leg(1), upperArm(1))
// Bake soft contact shadows in concave areas of the fixed riding pose.
function shadedMesh(field, mesh, distances) {
  mesh.shading = mesh.positions.map(([x, y, z], i) => {
    const [nx, ny, nz] = mesh.normals[i]
    let shade = 1
    for (const d of distances) {
      const clearance = field(x + d * nx, y + d * ny, z + d * nz)
      shade -= .15 * Math.max(0, Math.min(1, 1 - clearance / d))
    }
    return shade
  })
  return mesh
}
const tailored = shadedMesh(suit, suitMesh(suit, .012), [.025, .05, .085, .125])
// A smooth shoulder transition keeps the light strips attached to the sleeve.
const smooth = value => {
  const t = Math.min(1, Math.max(0, value))
  return t * t * (3 - 2 * t)
}
const sleeveRig = rider.rig(detailedRider, ['rider_shoulder_left', 'rider_shoulder_right', 'rider_collar'], (x, y, z) => {
  if (Math.abs(x) < .125) {
    return [3, smooth((.125 - Math.abs(x)) / .052) * smooth((y - .48) / .11) * smooth((z - .095) / .12)]
  }
  const weight = smooth((Math.abs(x) - .125) / .087) * smooth((z - .085) / .124) * smooth((y - .337) / .09)
  return [x < 0 ? 1 : 2, weight]
})
rider.indexedShape('tailored racing suit', [0, 0, 0], [tailored], 'suit', detailedRider, sleeveRig)
// The sole lands on the peg under the ball of the foot. Separate stations for
// heel, arch and toe keep the bottom flat while the toe box rolls upward.
const bootProfile = sampleProfiles([
  [-.376, .218, 0, -.036, -.036], [-.369, .218, .032, -.063, -.001],
  [-.344, .218, .046, -.072, .032], [-.309, .219, .05, -.077, .042],
  [-.276, .222, .048, -.078, .022], [-.241, .226, .047, -.087, -.006],
  [-.207, .231, .051, -.093, -.021], [-.163, .237, .052, -.095, -.03],
  [-.124, .239, .047, -.091, -.036], [-.103, .238, .034, -.083, -.045],
  [-.092, .238, 0, -.066, -.066],
], 4)
function bootPoint(side, [z, x, width, base, roof], a, lift) {
  const c = Math.cos(a), s = Math.sin(a)
  return [side * x + (width + lift) * Math.sign(s) * Math.abs(s) ** .78,
    (base + roof) * .5 - Math.sign(c) * Math.abs(c) ** (c > 0 ? .48 : .92) * ((roof - base) * .5 + lift), z]
}
function bootUpper(side, rows = bootProfile, lift = 0) {
  return skin(rows, 28, (row, u) => bootPoint(side, row, u * tau, row[2] ? lift : 0))
}
function instep(side, start) {
  return skin(steps(6), 16, ([u], v) => {
    const z = start + (u - .5) * .01
    const i = bootProfile.findIndex(row => row[0] >= z)
    const a = bootProfile[i - 1], b = bootProfile[i]
    const t = (z - a[0]) / (b[0] - a[0])
    const row = a.map((value, k) => value + (b[k] - value) * t)
    return bootPoint(side, row, Math.PI + (v - .5) * 2.3, .0035 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v))
  }, { closed: false })
}
// Keep the welt independent of the rounded ends of the upper.
function outsole(side, stripe = false) {
  return skin(stripe ? bootProfile.slice(2, -2) : bootProfile, stripe ? 4 : 24, ([z, x, width, base], u) => {
    // Tuck the end caps under the rounded toe and heel.
    if (z < -.344) z = -.344 + (z + .344) * .65
    if (z > -.124) z = -.124 + (z + .124) * .76
    const floor = z < -.344 ? -.072 - (z + .344) * .16 : z > -.108 ? -.083 + (z + .108) * .28 : base
    const taper = Math.min(1, width / .031)
    if (stripe) {
      return [side * (x + width + .0024 * taper), floor + .004 * (u - .5) * taper, z]
    }
    const c = Math.cos(tau * u), s = Math.sin(tau * u)
    return [side * x + (width + .0015 * taper) * Math.sign(s) * Math.abs(s) ** .53,
      floor - .003 - .009 * taper * Math.sign(c) * Math.abs(c) ** .73, z]
  }, { closed: !stripe })
}
const gaiter = side => [
  [0, [side * .216, -.057, -.32], 0, 0], [.2, [side * .217, .006, -.288], .057, .057],
  [.6, [side * .224, .053, -.214], .052, .054], [.88, [side * .226, .069, -.18], .053, .052],
  [1, [side * .227, .078, -.16], .046, .045],
]
rider.indexedShape('riding boots', [0, 0, 0], sides.flatMap(side =>
  [bootUpper(side), limb(gaiter(side), 28, 4)]), 'black', detailedRider)
rider.indexedShape('sole and ankle protectors', [0, 0, 0], sides.flatMap(side => [
  outsole(side),
  bootUpper(side, bootProfile.filter(([z]) => z >= -.149), .002),
  ...[-.24, -.224, -.208, -.192].map(start => instep(side, start)),
  limb(gaiter(side), 16, 4, { angle: side * 1.56, width: 1.33, lift: .002 }),
  machined([side * .258, .013, -.276], [side * .286, .013, -.276], [
    [0, 0], [.26, .019], [.7, .019], [.88, .017], [.9, .012], [.8, .011], [.8, 0],
  ]),
  machined([side * .28, .013, -.276], [side * .284, .013, -.276], [[0, .008], [.8, .008], [1, .006], [1, 0]], 6),
]), 'dark', detailedRider)
rider.indexedShape('matte full face helmet', [0, 0, 0], [helmetSurface(helmet, 64)], 'shell', head)
rider.indexedShape('smoked wraparound visor', [0, 0, 0], [shield(.005)], 'visor', head)
rider.indexedShape('visor gasket and chin vents', [0, 0, 0], [
  shield(.0025, { inset: .032 }),
  helmetBand(.62, .72, Math.PI, .002),
  ...[.81, .87, .93].map((t, i) => helmetBand(t, t + .034, .24 + i * .047, .003)),
  ...sides.flatMap(side => [0, 1, 2].map(i =>
    skin(steps(14), 3, ([u], v) => {
      const a = side * (.24 + .33 * u)
      const t = 2.037 + i * .056 + .08 * u + (v - .5) * .031 * Math.sin(Math.PI * (.02 + .96 * u))
      return helmetPoint(t, a, .002)
    }, { closed: false }))),
  ...sides.map(side => skin(steps(28), 3, ([u], v) => {
    const t = 1.93 - .15 * u ** 2 + .045 * v * (1 - .97 * u)
    return helmetPoint(t, Math.PI + side * (.08 + .76 * u), .001)
  }, { closed: false })),
  ...sides.map(side => hinge(side, [[-.009, 0], [-.007, .026], [.007, .026], [.009, 0]])),
], 'seal', head)

rider.indexedShape('recessed visor pivots', [0, 0, 0], sides.map(side =>
  hinge(side, [[-.011, 0], [-.011, .011], [-.007, .016], [.007, .016], [.011, .011], [.011, 0]])), 'gunmetal', head)

// Trace a ribbon across the outside of the continuous suit. Cast inwards
// from the visible side so a stripe cannot disappear into a blended joint.
function suitStripe(rows, side, top = false, columns = 4) {
  return skin(rows, columns, ([, a, b, width, tilt], phase) => {
    const offset = (phase - .5) * width * side * (top ? -1 : 1)
    const z = b + offset * Math.sin(tilt)
    const across = a + offset * Math.cos(tilt)
    let low = top ? .86 : .38
    const distance = d => top ? suit(across, d, z) : suit(d, across, z)
    while (low > 0 && distance(low) > 0) low -= .008
    if (low <= 0) throw new Error('Stripe missed the suit')
    let high = low + .008
    for (let i = 0; i < 10; i++) {
      const mid = (low + high) / 2
      if (distance(mid) < 0) low = mid
      else high = mid
    }
    return top ? [side * across, high + .002, z] : [side * (high + .002), across, z]
  }, { closed: false })
}
const spineLight = [
  [0, .058, -.36, .001, 0], [1, .075, -.28, .013, 0], [2, .079, -.16, .014, 0],
  [3, .077, .008, .014, 0], [4, .107, .128, .014, 0], [5, .126, .19, .011, 0], [6, .127, .226, .001, 0],
]
const legLight = [
  [0, .508, -.374, .001, 0], [1, .489, -.333, .015, 0], [2, .411, -.182, .016, .32],
  [3, .342, -.02, .014, .3], [4, .302, .08, .012, .4], [5, .28, .135, .011, .76],
  [6, .235, .161, .011, 1.57], [7, .191, .135, .011, 2.4], [8, .16, .061, .012, 2.8],
  [9, .12, -.052, .012, 2.8], [10, .058, -.202, .01, 2.7], [11, .018, -.273, .001, 2.7],
]
const armLight = [
  [0, .713, .133, .001, 0], [1, .688, .171, .011, .68], [2, .643, .195, .012, 1],
  [3, .579, .233, .011, 1.02], [4, .524, .276, .01, .85], [5, .501, .302, .001, .65],
]
// Cut inset panels on open, near-planar areas only. Project their grain in
// metres so it neither bunches up at the hips nor stretches at the cuffs.
function thighInsert(rows, side) {
  const panel = suitStripe(sampleProfiles(rows, 8), side, false, 16)
  panel.uv = panel.positions.flatMap(([, y, z]) => [z / .033, y / .033])
  return panel
}

const thighPanel = [
  [0, .434, -.303, .003, .4], [1, .401, -.259, .037, .4],
  [2, .363, -.181, .041, .4], [3, .326, -.091, .036, .4],
  [4, .296, -.017, .028, .4], [5, .282, .054, .002, .4],
]
rider.indexedShape('perforated leather inserts', [0, 0, 0], [
  ...sides.map(side => thighInsert(thighPanel, side)),
], 'weave', detailedRider)
const suitPiping = detail => sides.flatMap(side => [
  suitStripe(sampleProfiles(spineLight, detail ? 7 : 2), side, true),
  suitStripe(sampleProfiles(legLight, detail ? 7 : 2), side),
  suitStripe(sampleProfiles(armLight, detail ? 7 : 2), side),
])
rider.indexedShape('suit accent', [0, 0, 0], [
  ...suitPiping(true),
  ...sides.map(side => outsole(side, true)),
], 'accent', detailedRider, sleeveRig)
rider.indexedShape('helmet accent', [0, 0, 0], [
  shield(.006, { brow: .028 }),
  shield(.006, { cheek: .021 }),
  helmetBand(.734, .76, Math.PI, .002),
  // A continuous meridian avoids pinching or a seam at the crown.
  skin(steps(60), 4, ([u], v) => {
    const t = 1.87 + u * 3.14
    const point = helmetPoint(t > Math.PI ? tau - t : t, t > Math.PI ? Math.PI : 0, .001)
    point[0] = (v - .5) * .0038
    point[2] += .005 * Math.max(0, 1 - u * 32)
    return point
  }, { closed: false }),
  ...sides.map(side => hinge(side, [[-.010, .019], [-.010, .022], [.010, .022], [.010, .019]])),
], 'accent', head)
for (const [name, side] of [['left', -1], ['right', 1]]) {
  const mount = rider.node('rider_forearm_' + name, elbow(side), undefined, detailedRider)
  const sleeve = sampleProfiles([
    [-.118, 0, 0, 0], [-.058, .036, -.034, .037], [.06, .049, -.045, .046], [.26, .052, -.048, .046],
    [.44, .049, -.048, .044], [.62, .043, -.044, .037], [.81, .036, -.038, .032],
    [.92, .034, -.035, .03], [.958, .031, -.03, .026], [.985, .022, -.023, .019], [1, 0, -.004, -.004],
  ], 7)
  rider.indexedShape('race sleeve ' + name, [0, 0, 0], [bodySurface(sleeve, 48)], 'suit', mount)
  rider.indexedShape('sleeve accent ' + name, [0, 0, 0], [
    contour(sleeve, .06, .85, z => side * (1.58 + 1.26 * smooth(z / .91)), .145, .0012, 6),
  ], 'accent', mount)

  // A flexible seal follows the sleeve axis as the glove turns with the grip.
  const cuff = sampleProfiles([
    [.855, .034, -.036, .03], [.875, .038, -.041, .033], [.895, .039, -.042, .035],
    [.945, .039, -.042, .035], [.962, .038, -.041, .034], [.987, .035, -.038, .032],
    [1.012, .031, -.033, .027], [1.032, .022, -.025, .019], [1.044, 0, -.004, -.004],
  ], 4)
  rider.indexedShape('gauntlet cuff ' + name, [0, 0, 0], [bodySurface(cuff, 48)], 'black', mount)
  rider.indexedShape('glove accent ' + name, [0, 0, 0], [
    skin(cuff.filter(([z]) => z >= .907 && z <= .921), 32, (row, u) =>
      hullPoint(row, Math.PI + (u - .5) * 3.25, .0007), { closed: false }),
  ], 'accent', mount)

  const hand = rider.node('rider_hand_' + name, [side * .312, .557, .675], undefined, detailedRider)
  // Finger radii decrease past the knuckles. Stagger the tips under the grip.
  const fingers = [.018, .021, .019, .014].map((knuckle, i) => {
    const x = side * (i - 1.5) * .023
    const radius = [.0117, .012, .0115, .0104][i]
    const reach = [.005, -.004, .002, .012][i]
    return [
      [x * .86, .012, -.039, .013], [x, knuckle, -.02, radius + .001],
      [x, knuckle - .002, .001, radius], [x, .002, .022, radius - .0006],
      [x, -.014, .033, radius], [x, -.031, .036, radius - .0012],
      [x, -.049, .03, radius - .001], [x * .98, -.061, .018, radius - .0016],
      [x * .95, -.063, reach, radius - .002],
    ]
  })
  const thumb = [
    [-side * .03, -.009, -.058, .019], [-side * .04, -.015, -.045, .017],
    [-side * .046, -.032, -.035, .015], [-side * .046, -.051, -.025, .013],
    [-side * .034, -.062, -.015, .0115],
  ]
  const glove = gloveField(fingers, thumb)
  const surface = suitMesh(glove, .003, [.14, .14, .18], -.09, -.115)
  rider.indexedShape('racing glove ' + name, [0, 0, 0], [
    shadedMesh(glove, surface, [.004, .008, .014, .022]),
  ], 'black', hand)

}
const coarse = rows => rows.filter((_, i) => i % 3 === 0 || i === rows.length - 1)
rider.indexedShape('distant riding silhouette', [0, 0, 0], [
  suitMesh(suit, .026), placed(helmetSurface(coarse(helmet), 16), headOffset),
  ...sides.flatMap(side => [
    bootUpper(side, coarse(bootProfile)), tube(elbow(side), [side * .312, .557, .675], .047, 8),
  ]),
], 'suit', distantRider)
rider.indexedShape('distant rider accent', [0, 0, 0], suitPiping(false), 'accent', distantRider)
await rider.save('models/rider.glb')

const arena = ARENAS[0]
const stage = asset()
stage.shape('arena_deck', [0, -.065, 0], box(arena.half * 2, .12, arena.half * 2), 'graphite')
for (let index = -8; index <= 8; index += 2) {
  const x = index * 10.5
  for (const side of [-1, 1]) {
    stage.shape('violet deck inlay', [x, .028, side * 54], box(4, .035, .26), 'violet')
    stage.shape('amber deck inlay', [side * 83, .028, x], box(.32, .03, 5), 'gold')
    stage.shape('gantry lamp', [x, 7, side * 108], box(5.5, .32, 1.1), 'violet')
    stage.shape('gantry', [x, 2.5, side * 108], box(.75, 8.6, 1.3), 'pearl')
  }
}
await stage.save('examples/ion-deck.glb')

const sampleRate = 22050
const sampleCount = Math.round(sampleRate * .52)
const sound = Buffer.alloc(44 + sampleCount * 2)
sound.write('RIFF', 0)
sound.writeUInt32LE(sound.length - 8, 4)
sound.write('WAVEfmt ', 8)
sound.writeUInt32LE(16, 16)
sound.writeUInt16LE(1, 20) // PCM
sound.writeUInt16LE(1, 22) // Mono
sound.writeUInt32LE(sampleRate, 24)
sound.writeUInt32LE(sampleRate * 2, 28)
sound.writeUInt16LE(2, 32)
sound.writeUInt16LE(16, 34)
sound.write('data', 36)
sound.writeUInt32LE(sampleCount * 2, 40)
let seed = 1789
let filtered = 0
let phase = 0
for (let sample = 0; sample < sampleCount; sample++) {
  const time = sample / sampleRate
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  const noise = seed / 2 ** 31 - 1
  filtered += (.18 * Math.exp(-9 * time) + .018) * (noise - filtered)
  phase += 2 * Math.PI * (34 + 91 * Math.exp(-19 * time)) / sampleRate
  const shock = .48 * Math.sin(phase) * Math.exp(-8 * time)
  const debris = (.63 * filtered + .13 * noise * Math.exp(-42 * time)) * Math.exp(-7 * time)
  const envelope = Math.min(1, time / .003, (.52 - time) / .025)
  sound.writeInt16LE(Math.round(32767 * Math.tanh(shock + debris) * envelope), 44 + sample * 2)
}
await writeFile(new URL('examples/ion-impact.wav', directory), sound)
console.log('Generated Vector, mounted rider, Ion, alternate arena GLB files and Ion impact audio')

