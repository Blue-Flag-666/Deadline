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
  suit: [.029, .039, .053], weave: [.061, .078, .096], visor: [.042, .113, .158],
}

function carbonTexture() {
  const size = 64
  const pixels = Buffer.alloc((size + 1) * size)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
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
    json.images = [{ bufferView, mimeType: 'image/png' }]
    json.samplers = [{ minFilter: 9987, magFilter: 9729 }]
    json.textures = [{ source: 0, sampler: 0 }]
    return { index: 0 }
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
      ...(name === 'carbon' ? { baseColorTexture: embedTexture(carbonTexture()) } : {}),
      metallicFactor: { dark: 0, rubber: 0, suit: 0, weave: 0, visor: .37, black: .13, gunmetal: .54 }[name] ?? .25,
      roughnessFactor: { rubber: .86, suit: .72, weave: .83, visor: .18, carbon: .36, black: .61, gunmetal: .33, lens: .25 }[name] ?? .47 },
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
  function indexedShape(name, position, surfaces, finish, parent) {
    const positions = [], normals = [], uv = [], indices = []
    for (const surface of surfaces) {
      const base = positions.length / 3
      for (const point of surface.positions) positions.push(...rh(point))
      for (const normal of surface.normals) normals.push(...rh(normal))
      if (finish === 'carbon') uv.push(...surface.uv)
      for (const [a, b, c] of surface.triangles) indices.push(base + a, base + c, base + b)
    }
    const attributes = { POSITION: accessor(positions, 3), NORMAL: accessor(normals, 3) }
    if (uv.length) attributes.TEXCOORD_0 = accessor(uv, 2)
    const byteLength = indices.length * 2
    const data = Buffer.alloc(Math.ceil(byteLength / 4) * 4)
    indices.forEach((index, offset) => data.writeUInt16LE(index, offset * 2))
    const bufferView = json.bufferViews.push({ buffer: 0, byteOffset: length, byteLength, target: 34963 }) - 1
    segments.push(data)
    length += data.length
    const index = json.accessors.push({ bufferView, componentType: 5123, type: 'SCALAR', count: indices.length }) - 1
    const mesh = json.meshes.push({ name, primitives: [{ attributes, indices: index, material: material(finish) }] }) - 1
    node(name, position, mesh, parent)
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
  return { node, shape, indexedShape, save }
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
function contour(profiles, start, end, angle, breadth, lift = .009, columns = 4) {
  const rows = profiles.filter(([z]) => z >= start && z <= end)
  const first = rows[0][0], last = rows.at(-1)[0]
  return skin(rows, columns, (row, phase) => {
    const distance = Math.min(row[0] - first, last - row[0])
    const taper = Math.sqrt(Math.max(.025, Math.min(1, distance / .07)))
    const center = typeof angle === 'function' ? angle(row[0]) : angle
    return hullPoint(row, center + (phase - .5) * breadth * taper, lift)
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
  const delta = end.map((value, axis) => value - start[axis])
  const length = Math.hypot(...delta)
  const [dx, dy, dz] = delta.map(value => value / length)
  const horizontal = Math.hypot(dx, dz)
  const tx = -dz / horizontal, tz = dx / horizontal
  const orient = ([x, y, z]) => [dx * x - tz * dy * y + tx * z,
    dy * x + horizontal * y, dz * x + tx * dy * y + tz * z]
  const cap = Math.min(radius, length / 4)
  const surface = turnedSurface([[0, 0], [cap * .38, radius * .77], [cap, radius],
    [length - cap, radius], [length - cap * .38, radius * .77], [length, 0]], sections, 1)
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
  const surface = skin(profiles, columns, ([t, x, y, z, width, depth], phase, index) => {
    const { across, up } = frames[index]
    const taper = Math.max(.05, Math.min(1, t * 10, (1 - t) * 12))
    const angle = piping ? piping.angle + (phase - .5) * piping.width * taper : phase * tau
    const lift = piping ? piping.lift ?? .006 : 0
    const a = Math.sin(angle) * (Math.max(0, width) + lift), b = -Math.cos(angle) * (Math.max(0, depth) + lift)
    return [x, y, z].map((value, axis) => value + across[axis] * a + up[axis] * b)
  }, { closed: !piping })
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
  [-.859, 0, .325, .325], [-.815, .093, .288, .36], [-.697, .157, .222, .391],
  [-.53, .163, .183, .365], [-.35, .158, .096, .353], [-.151, .178, .05, .387],
  [.064, .214, .035, .45], [.256, .237, .046, .495], [.401, .232, .093, .504],
  [.548, .204, .163, .49], [.668, .163, .246, .463], [.772, .107, .303, .42],
  [.82, .061, .34, .402], [.835, 0, .371, .371],
], 6)
const keel = sampleProfiles([
  [-.514, 0, .153, .153], [-.473, .075, .045, .21], [-.381, .122, -.097, .214],
  [-.24, .139, -.193, .19], [-.05, .155, -.258, .163], [.164, .173, -.29, .191],
  [.328, .177, -.281, .221], [.432, .159, -.231, .252], [.507, .125, -.111, .278],
  [.57, .104, .058, .304], [.629, .077, .179, .325], [.69, 0, .318, .318],
], 6)

const saddle = sampleProfiles([[-.724, 0, .342, .342], [-.667, .097, .343, .402], [-.543, .151, .330, .418],
  [-.39, .158, .339, .411], [-.24, .131, .347, .413], [-.14, .090, .368, .416], [-.09, 0, .409, .409]], 5)

const gripStarts = sides.map(side => [side * .222, .523, .701])
const gripEnds = sides.map(side => [side * .402, .531, .649])
const steeringCenter = [0, .453, .671]
const steering = vector.node('steering_pivot', steeringCenter)
const underSteering = point => point.map((value, axis) => value - steeringCenter[axis])
const dash = sampleProfiles([[.472, 0, .521, .521], [.527, .090, .506, .552], [.584, .112, .478, .565],
  [.647, .109, .472, .574], [.710, .078, .434, .551], [.750, 0, .470, .470]], 4)

vector.indexedShape('woven carbon fairing', [0, 0, 0], [bodySurface(hull, 48), bodySurface(keel, 40)], 'carbon')
vector.indexedShape('seat and recessed channels', [0, 0, 0], [
  bodySurface(saddle, 32),
  ...sides.flatMap(side => [
    contour(keel, -.39, .58, z => side * (1.36 + .39 * Math.sin(5 * z)), .43, .004, 8),
    contour(hull, -.48, .736, z => side * (1.62 + .38 * Math.sin(5 * z)), .33, .004, 8),
  ]),
], 'black')
vector.indexedShape('cockpit and foot pegs', [0, 0, 0], [
  bodySurface(dash, 32),
  ...sides.flatMap(side => [
    tube([side * .084, .024, -.335], [side * .222, -.067, -.306], .023),
    tube([side * .185, -.067, -.306], [side * .277, -.067, -.306], .014),
    contour(keel, -.34, .477, z => side * (1.13 + .39 * Math.sin(5 * z)), .061, .006),
    contour(saddle, -.65, -.17, side * 2.16, .057, .003),
  ]),
], 'gunmetal')
vector.indexedShape('clip-on grips', underSteering([0, 0, 0]), gripStarts.map((start, i) =>
  tube(start, gripEnds[i], .023)), 'black', steering)
const gripPoint = (i, t) => gripStarts[i].map((v, axis) => v + (gripEnds[i][axis] - v) * t)
vector.indexedShape('clip-on supports and levers', underSteering([0, 0, 0]), sides.flatMap((side, i) => [
  tube([side * .056, .451, .66], gripPoint(i, .125), .022),
  tube(gripPoint(i, .065), [side * .244, .505, .761], .011),
  tube([side * .236, .506, .761], [side * .367, .513, .73], .008),
  tube([side * .361, .513, .732], [side * .4, .517, .704], .008),
  ...[.03, .164, .87, .935].map(t => tube(gripPoint(i, t), gripPoint(i, t + .05), .027, 20)),
  ...[.22, .26, .74, .78, .82].map(t => tube(gripPoint(i, t), gripPoint(i, t + .018), .024, 16)),
]), 'gunmetal', steering)
vector.indexedShape('switch housings', underSteering([0, 0, 0]), sides.flatMap((side, i) => [
  tube(gripPoint(i, -.08), gripPoint(i, .198), .038, 24),
  tube(gripPoint(i, .894), gripPoint(i, 1.03), .026, 24),
  tube([side * .125, .478, .684], [side * .17, .496, .691], .029),
]), 'black', steering)
vector.indexedShape('switch accent', underSteering([0, 0, 0]), sides.flatMap((side, i) => [
  tube(gripPoint(i, .13), gripPoint(i, .153), .0385, 24),
  tube(gripPoint(i, .942), gripPoint(i, .969), .027, 24),
  tube([side * .148, .513, .679], [side * .158, .516, .681], .003, 10),
  tube([side * .22, .552, .681], [side * .232, .553, .678], .005, 12),
]), 'accent', steering)
vector.indexedShape('swept accent', [0, 0, 0], sides.flatMap(side => [
  contour(hull, -.839, .82, z => side * (1.83 + .38 * Math.sin(5 * z)), .155, .008, 6),
  contour(hull, -.11, .782, z => side * (2.41 + .23 * Math.sin(5 * z - .5)), .062, .006),
  contour(keel, -.463, .56, z => side * (1.02 + .4 * Math.sin(5 * z - 1.54)), .033, .008),
  contour(keel, -.468, .6, z => side * (.78 + .4 * Math.sin(5 * z - 1.54)), .087, .008),
  contour(keel, -.14, .613, z => side * (1.57 + .39 * Math.sin(5 * z)), .051, .008),
  contour(dash, .53, .747, side * 2.48, .19, .003, 6),
]), 'accent')
vector.indexedShape('paired headlamp lenses', [0, 0, 0], sides.map(side =>
  contour(hull, .74, .85, side * 1.65, .34, .007, 6)), 'lens')
vector.indexedShape('brake lens', [0, 0, 0], sides.map(side =>
  contour(hull, -.829, -.729, side * 1.11, .70, .010, 8)), 'lens')
vector.indexedShape('dashboard glass', [0, 0, 0], [contour(dash, .531, .677, Math.PI, 1.14, .003, 12)], 'visor')

vector.node('camera_first', [0, .8, .34])
vector.node('trail_origin', trailOrigin)
for (const [index, name] of ['grip_left', 'grip_right'].entries()) {
  const midpoint = gripStarts[index].map((coord, axis) => (coord + gripEnds[index][axis]) / 2)
  midpoint[1] += .030
  vector.node(name, underSteering(midpoint), undefined, steering)
}
for (const [name, z, width] of [['front_wheel', frontZ, .174], ['rear_wheel', rearZ, .208]]) {
  const at = [0, -.083, z]
  vector.indexedShape(name, at, [tireSurface(width)], 'rubber')
  // Revolve a closed rim cross-section around an empty center.
  const lip = [[width, .336], [width + .012, .325], [width + .014, .299], [width + .008, .279],
    [width - .010, .273], [width - .023, .273], [width - .034, .261]]
  const mirroredLip = lip.toReversed().map(([x, radius]) => [-x, radius])
  vector.indexedShape(name + ' rim', at, [turnedSurface([[-width, .336], ...lip, ...mirroredLip], 56, 1)], 'gunmetal')
  vector.indexedShape(name + ' glow', at, sides.flatMap(side => [
    placed(turnedSurface([[-.004, .269], [0, .270], [.004, .279], [.004, .319], [0, .327], [-.004, .328]], 56, 1),
      [side * (width + .017), 0, 0]),
    turnedSurface([[-.082, .428], [-.075, .431], [-.047, .433], [-.040, .431]].map(([x, radius]) => [x * side, radius])
      .sort(([a], [b]) => a - b), 64, 1),
  ]), 'accent')
}
await vector.save('models/vector.glb')

const rider = asset()
const detailedRider = rider.node('driver_full', [0, 0, 0])
const distantRider = rider.node('driver_low', [0, 0, 0])
const headOffset = [0, .79, .392]
const head = rider.node('driver_head', headOffset, undefined, detailedRider)
rider.node('driver_eye', [0, .072, -.137], undefined, head)
const torso = sampleProfiles([
  [-.522, 0, .493, .493], [-.519, .031, .468, .518], [-.508, .069, .443, .546], [-.483, .11, .413, .578],
  [-.432, .145, .396, .608], [-.351, .16, .392, .62], [-.24, .148, .404, .612],
  [-.128, .133, .436, .626], [.012, .162, .472, .695], [.134, .197, .495, .749],
  [.215, .203, .5, .755], [.268, .174, .532, .734], [.329, .106, .567, .702], [.369, 0, .633, .633],
], 5)
// Horizontal sections let the chin project forward independently of the crown.
const helmet = sampleProfiles([
  [-.166, 0, .119, .119], [-.162, .046, .078, .151], [-.144, .085, .003, .169],
  [-.105, .115, -.095, .181], [-.062, .135, -.15, .176], [.006, .145, -.174, .169],
  [.071, .137, -.171, .156], [.122, .118, -.142, .128], [.156, .085, -.105, .091],
  [.174, .046, -.066, .044], [.177, .03, -.046, .023], [.18, 0, -.012, -.012],
], 4)
function helmetSurface(rows, columns, arc, lift = 0) {
  const surface = skin(rows, columns, ([y, width, back, front], phase) => {
    const angle = arc ? (phase * 2 - 1) * arc(y) : phase * tau
    const c = Math.cos(angle)
    const z = (back + front) / 2 + ((front - back) / 2 + lift) * c
    return [Math.sin(angle) * (width + lift), y * .92 - .24 * z, z]
  }, { closed: !arc })
  if (!arc) {
    surface.normals.fill([0, -1, 0], 0, columns + 1)
    surface.normals.fill([0, 1, 0], -columns - 1)
  }
  return surface
}
const neck = sections => tube([0, .642, .22], [0, .743, .332], .078, sections)
const elbow = side => [side * .268, .483, .331]
const leg = side => [
  [0, [side * .072, .499, -.412], 0, 0], [.085, [side * .11, .471, -.341], .081, .094],
  [.22, [side * .164, .395, -.180], .087, .094], [.36, [side * .214, .317, -.011], .075, .08],
  [.49, [side * .25, .270, .145], .063, .065], [.56, [side * .255, .227, .167], .062, .058],
  [.66, [side * .258, .186, .068], .062, .063], [.81, [side * .232, .103, -.127], .056, .055],
  [.94, [side * .217, .010, -.283], .044, .046],
  [1, [side * .218, -.042, -.338], 0, 0],
]
const upperArm = side => [
  [0, [side * .112, .667, .117], 0, 0], [.16, [side * .169, .667, .161], .072, .075],
  [.30, [side * .203, .644, .193], .074, .076], [.52, [side * .235, .58, .231], .061, .065],
  [.78, [side * .257, .511, .289], .049, .054], [.92, elbow(side), .048, .049],
  [1, [side * .273, .478, .37], 0, 0],
]
rider.indexedShape('tailored racing suit', [0, 0, 0], [bodySurface(torso, 36),
  neck(16), ...sides.flatMap(side => [
    limb(leg(side), 20, 4), limb(upperArm(side), 18, 3),
  ]),
], 'suit', detailedRider)
const boots = side => [[0, [side * .214, -.016, -.375], 0, 0], [.20, [side * .218, -.018, -.34], .052, .071],
  [.48, [side * .226, -.039, -.268], .055, .053], [.80, [side * .241, -.064, -.156], .052, .039],
  [.94, [side * .241, -.072, -.119], .037, .029], [1, [side * .241, -.072, -.108], 0, 0]]
rider.indexedShape('riding boots and knee protectors', [0, 0, 0], sides.flatMap(side => [
  limb(boots(side), 18),
  limb([[0, [side * .29, .181, .069], 0, 0], [.28, [side * .307, .216, .122], .028, .043],
    [.63, [side * .308, .245, .167], .031, .044], [1, [side * .28, .269, .207], 0, 0]], 16, 3),
]), 'black', detailedRider)
rider.indexedShape('suit stretch panels and shoulder panels', [0, 0, 0], sides.flatMap(side => [
  contour(torso, -.41, .235, z => side * (1.29 + .15 * Math.sin(z * 7)), .78, .004, 8),
  contour(torso, -.473, -.244, side * 2.04, .75, .003, 10),
  contour(torso, -.06, .290, side * 2.08, .65, .004, 8),
  limb(upperArm(side), 6, 3, { angle: side * 1.52, width: .96, lift: .003 }),
]), 'weave', detailedRider)
rider.indexedShape('full face helmet', [0, 0, 0], [helmetSurface(helmet, 48)], 'dark', head)
const visorRows = helmet.filter(([y]) => y >= -.062 && y <= .071)
const visorArc = y => 1.64 - 56 * (y - .008) ** 2
rider.indexedShape('smoked wraparound visor', [0, 0, 0], [
  helmetSurface(visorRows, 36, visorArc, .004),
], 'visor', head)
rider.indexedShape('chin vents and visor hinge trim', [0, 0, 0], [
  helmetSurface(helmet.filter(([y]) => y >= -.144 && y <= -.105), 16, () => .46, .003),
  ...sides.map(side => placed(turnedSurface([[-.01, 0], [-.008, .024], [0, .029], [.008, .024], [.01, 0]], 24),
    [side * .143, .01, -.022])),
], 'black', head)
const suitPiping = (profiles, detail) => [
  ...sides.flatMap(side => [
    contour(profiles, -.466, .283, z => side * (2.42 + .25 * Math.sin(z * 8)), .105, .008, detail ? 6 : 2),
    contour(profiles, -.38, .254, z => side * (1.37 + .42 * Math.cos((z + .18) * 6)), .118, .008, detail ? 6 : 2),
    limb(leg(side), detail ? 6 : 2, 4, { angle: side * 1.57, width: .21 }),
  ]),
]
rider.indexedShape('suit accent', [0, 0, 0], [
  ...suitPiping(torso, true),
  ...sides.flatMap(side => [
    limb(upperArm(side), 6, 3, { angle: side * 1.50, width: .20 }),
    limb(boots(side), 6, 3, { angle: side * 1.24, width: .23 }),
    limb(leg(side), 4, 3, { angle: side * 1.11, width: .074 }),
  ]),
], 'accent', detailedRider)
function visorSeal(edge, adjacent) {
  const inset = edge.map((value, i) => value + (adjacent[i] - value) * .42)
  return helmetSurface([edge, inset].sort((a, b) => a[0] - b[0]), 36, visorArc, .006)
}
rider.indexedShape('helmet accent', [0, 0, 0], [
  visorSeal(visorRows[0], visorRows[1]),
  visorSeal(visorRows.at(-1), visorRows.at(-2)),
  helmetSurface(helmet.filter(([y]) => y >= -.144 && y < -.122), 28, () => 2.55, .004),
  ...sides.map(side => placed(turnedSurface([[-.002, .016], [0, .019], [.002, .016]], 24, 1),
    [side * .153, .01, -.022])),
], 'accent', head)
for (const [name, side] of [['left', -1], ['right', 1]]) {
  const mount = rider.node('rider_forearm_' + name, elbow(side), undefined, detailedRider)
  const sleeve = sampleProfiles([
    [-.118, 0, 0, 0], [-.058, .036, -.034, .037], [.06, .049, -.045, .046], [.26, .052, -.048, .046],
    [.57, .044, -.049, .036], [.80, .037, -.043, .031], [.96, .038, -.039, .033],
    [1.035, .034, -.036, .031], [1.06, 0, -.004, -.004],
  ], 3)
  rider.indexedShape('race sleeve ' + name, [0, 0, 0], [bodySurface(sleeve, 22)], 'suit', mount)
  rider.indexedShape('elbow and cuff fabric ' + name, [0, 0, 0], [
    contour(sleeve, .10, .53, Math.PI + side * 1.13, .76, .004),
    contour(sleeve, .84, .98, side * .88, .87, .004),
  ], 'weave', mount)
  rider.indexedShape('sleeve accent ' + name, [0, 0, 0], [
    contour(sleeve, .08, .83, Math.PI + side * .46, .29, .006, 6),
    contour(sleeve, .80, .90, Math.PI, 1.85, .004, 10),
    contour(sleeve, .92, 1.027, Math.PI, 1.85, .004, 10),
  ], 'accent', mount)

  const hand = rider.node('rider_hand_' + name, [side * .312, .557, .675], undefined, detailedRider)
  const palm = sampleProfiles([
    [-.086, 0, -.007, -.007], [-.070, .035, -.027, .031], [-.048, .042, -.031, .035],
    [-.013, .050, -.029, .038], [.023, .049, -.030, .036], [.040, .042, -.039, .028], [.052, 0, -.025, -.025],
  ], 3)
  const fingers = Array.from({ length: 4 }, (_, index) => {
    const x = side * (index - 1.5) * .022
    const reach = [.035, .039, .037, .031][index]
    return limb([
      [0, [x, .012, .002], 0, 0], [.18, [x, .015, .019], .0115, .013],
      [.36, [x, .001, reach], .0114, .012], [.58, [x, -.029, reach], .0108, .011],
      [.78, [x, -.053, reach * .66], .0105, .01], [.93, [x, -.061, .003], .009, .009],
      [1, [x, -.06, -.009], 0, 0],
    ], 12, 3)
  })
  const thumb = limb([[0, [-side * .031, -.004, -.035], 0, 0], [.28, [-side * .046, -.010, -.018], .017, .014],
    [.65, [-side * .052, -.027, .001], .014, .011], [1, [-side * .043, -.046, .017], 0, 0]], 12, 3)
  rider.indexedShape('racing glove ' + name, [0, 0, 0], [bodySurface(palm, 32), thumb, ...fingers], 'black', hand)
  rider.indexedShape('glove knuckle panels ' + name, [0, 0, 0], [
    contour(palm, -.073, .007, Math.PI, 1.92, .003, 16),
    ...Array.from({ length: 4 }, (_, i) => {
      const x = side * (i - 1.5) * .022
      return tube([x, .033 - Math.abs(x) * .17, -.012], [x, .031 - Math.abs(x) * .17, .027], .01, 12)
    }),
  ], 'weave', hand)
  rider.indexedShape('articulated backhand ' + name, [0, 0, 0], [
    ...[-.055, -.043, -.031].map(z => {
      const strip = sampleProfiles(palm.filter(row => Math.abs(row[0] - z) < .013), 3)
      return contour(strip, z - .005, z + .005, Math.PI, 1.56, .005, 12)
    }),
    contour(palm, -.063, -.009, Math.PI, .076, .006),
  ], 'dark', hand)
  rider.indexedShape('glove accent ' + name, [0, 0, 0], [
    contour(palm, -.066, .024, Math.PI - side * .92, .157, .004),
    contour(palm, -.066, .024, Math.PI + side * .92, .157, .004),
    ...[-1.5, -.5, .5, 1.5].map(i => tube([i * .022, .042 - Math.abs(i) * .0035, .005],
      [i * .022, .041 - Math.abs(i) * .0035, .016], .0018, 8)),
  ], 'accent', hand)
}
const coarse = rows => rows.filter((_, i) => i % 3 === 0 || i === rows.length - 1)
rider.indexedShape('distant riding silhouette', [0, 0, 0], [
  bodySurface(coarse(torso), 12), placed(helmetSurface(coarse(helmet), 16), headOffset),
  neck(8),
  ...sides.flatMap(side => [
    limb(leg(side), 10, 2), limb(upperArm(side), 8, 1), limb(boots(side), 8, 1),
    tube(elbow(side), [side * .312, .557, .675], .047, 8),
  ]),
], 'suit', distantRider)
rider.indexedShape('distant rider accent', [0, 0, 0], suitPiping(coarse(torso), false), 'accent', distantRider)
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

