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
function limb(sections, columns = 16, subdivisions = 2) {
  const profiles = sampleProfiles(sections.map(([t, center, width, depth]) => [t, ...center, width, depth]), subdivisions)
  const frames = profiles.map((_, index) => {
    const previous = profiles[Math.max(0, index - 1)]
    const next = profiles[Math.min(profiles.length - 1, index + 1)]
    const delta = next.slice(1, 4).map((value, axis) => value - previous[axis + 1])
    const length = Math.hypot(...delta)
    const [dx, dy, dz] = delta.map(value => value / length)
    const horizontal = Math.hypot(dx, dz)
    return { forward: [dx, dy, dz], across: [dz / horizontal, 0, -dx / horizontal],
      up: [-dx * dy / horizontal, horizontal, -dz * dy / horizontal] }
  })
  const surface = skin(profiles, columns, ([, x, y, z, width, depth], phase, index) => {
    const { across, up } = frames[index]
    const a = Math.sin(phase * tau) * Math.max(0, width), b = -Math.cos(phase * tau) * Math.max(0, depth)
    return [x, y, z].map((value, axis) => value + across[axis] * a + up[axis] * b)
  })
  for (const [index, sign] of [[0, -1], [frames.length - 1, 1]]) {
    const normal = frames[index].forward.map(value => value * sign)
    const start = index * (columns + 1)
    surface.normals.fill(normal, start, start + columns + 1)
  }
  return surface
}

const vector = asset()
const frontZ = .86, rearZ = -.87
const hull = sampleProfiles([
  [-.837, 0, .280, .280], [-.783, .093, .231, .333], [-.657, .165, .173, .385],
  [-.40, .202, .107, .383], [-.13, .234, .049, .445], [.145, .274, .025, .530],
  [.382, .280, .046, .548], [.554, .255, .111, .513], [.688, .201, .168, .469],
  [.798, .129, .202, .396], [.854, 0, .295, .295],
], 5)
const saddle = sampleProfiles([[-.724, 0, .342, .342], [-.667, .097, .343, .402], [-.543, .151, .330, .418],
  [-.39, .158, .339, .411], [-.24, .131, .347, .413], [-.14, .090, .368, .416], [-.09, 0, .409, .409]], 5)

const gripStarts = sides.map(side => [side * .275, .489, .694])
const gripEnds = sides.map(side => [side * .478, .521, .589])
const steeringCenter = [0, .411, .712]
const steering = vector.node('steering_pivot', steeringCenter)
const underSteering = point => point.map((value, axis) => value - steeringCenter[axis])
const dash = sampleProfiles([[.472, 0, .521, .521], [.527, .090, .506, .552], [.584, .112, .478, .565],
  [.647, .109, .472, .574], [.710, .078, .434, .551], [.750, 0, .470, .470]], 4)

vector.indexedShape('slim woven carbon fairing', [0, 0, 0], [bodySurface(hull, 48)], 'carbon')
vector.indexedShape('saddle and drive casing', [0, 0, 0], [
  bodySurface(saddle, 32),
  bodySurface(sampleProfiles([[-.57, 0, .049, .049], [-.48, .104, -.064, .133], [-.27, .175, -.183, .158],
    [.045, .203, -.202, .173], [.33, .164, -.146, .158], [.47, .094, -.048, .124], [.53, 0, .057, .057]], 3), 24),
  ...sides.map(side => contour(hull, -.29, .57, z => side * (1.12 + .20 * Math.sin(z * 4)), .30, .004)),
], 'black')

vector.indexedShape('cockpit and foot pegs', [0, 0, 0], [
  bodySurface(dash, 32),
  ...sides.map(side => tube([side * .157, -.074, -.29], [side * .250, -.072, -.31], .019)),
  ...sides.map(side => tube([side * .075, -.056, -.418], [side * .099, -.073, -.576], .027)),
  ...sides.flatMap(side => [
    contour(hull, -.51, .60, side * 2.34, .045, .005),
    contour(saddle, -.65, -.17, side * 2.16, .057, .0028),
  ]),
], 'gunmetal')
vector.indexedShape('clip-on grips', underSteering([0, 0, 0]), gripStarts.map((start, i) =>
  tube(start, gripEnds[i], .040)), 'black', steering)
vector.indexedShape('clip-on supports and levers', underSteering([0, 0, 0]), [
  ...sides.flatMap((side, i) => [
    tube([side * .094, .389, .711], [side * .319, .496, .671], .027),
    tube([side * .227, .465, .700], [side * .414, .500, .681], .012),
    tube([side * .414, .500, .681], [side * .446, .504, .659], .012),
    ...[.06, .90].map(t => {
      const at = k => gripStarts[i].map((value, axis) => value + (gripEnds[i][axis] - value) * k)
      return tube(at(t), at(t + .065), .043, 18)
    }),
  ]),
], 'gunmetal', steering)
vector.indexedShape('contour accent', [0, 0, 0], sides.flatMap(side => [
  contour(hull, -.800, .808, z => side * (1.86 + .43 * Math.sin((z + .28) * 2.90)), .55, .005, 8),
  contour(hull, -.25, .68, z => side * (1.00 + .20 * Math.sin(z * 4.6)), .25, .005, 6),
  contour(dash, .530, .747, side * 2.48, .40, .002, 6),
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
  midpoint[1] += .042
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
const headOffset = [0, -.105, .103]
const head = rider.node('driver_head', headOffset, undefined, detailedRider)
rider.node('driver_eye', [0, 1.07, .087], undefined, head)
const torso = sampleProfiles([[-.52, 0, .48, .48], [-.43, .135, .411, .598], [-.275, .139, .444, .650],
  [-.110, .152, .467, .677], [.067, .189, .499, .702], [.216, .204, .528, .727],
  [.299, .151, .565, .711], [.361, .072, .584, .682], [.393, 0, .631, .631]], 5)
const helmet = sampleProfiles([[.113, 0, .950, .950], [.148, .077, .876, 1.037], [.217, .115, .850, 1.092],
  [.302, .119, .828, 1.104], [.378, .116, .819, 1.086], [.440, .094, .829, 1.053],
  [.487, .062, .850, 1.007], [.507, 0, .920, .920]], 5)
const neck = sections => tube([0, .619, .292], [0, .822, .366], .059, sections)
const elbow = side => [side * .258, .549, .408]
const thighs = side => [
  [0, [side * .067, .503, -.410], 0, 0], [.16, [side * .107, .480, -.351], .081, .098],
  [.42, [side * .186, .390, -.193], .082, .087], [.70, [side * .235, .303, -.016], .067, .070],
  [.91, [side * .261, .248, .136], .053, .056], [1, [side * .260, .231, .196], 0, 0],
]
const shins = side => [
  [0, [side * .263, .262, .198], 0, 0], [.15, [side * .262, .237, .133], .053, .055],
  [.43, [side * .257, .167, -.021], .051, .060], [.78, [side * .235, .027, -.228], .042, .046],
  [1, [side * .232, -.042, -.338], 0, 0],
]
const upperArm = side => [
  [0, [side * .124, .656, .162], 0, 0], [.21, [side * .171, .649, .215], .060, .066],
  [.46, [side * .213, .620, .276], .054, .058], [.79, [side * .254, .575, .363], .046, .048],
  [1, elbow(side), 0, 0],
]
rider.indexedShape('tailored racing suit', [0, 0, 0], [bodySurface(torso, 36),
  neck(16), ...sides.flatMap(side => [
    limb(thighs(side)), limb(shins(side)), limb(upperArm(side)),
  ]),
], 'suit', detailedRider)
rider.indexedShape('riding boots and knee protectors', [0, 0, 0], sides.flatMap(side => [
  limb([[0, [side * .232, -.037, -.377], 0, 0], [.20, [side * .233, -.039, -.339], .048, .065],
    [.48, [side * .239, -.046, -.275], .048, .046], [.80, [side * .250, -.055, -.143], .046, .030],
    [1, [side * .251, -.061, -.105], 0, 0]], 18),
  limb([[0, [side * .284, .217, .081], 0, 0], [.31, [side * .288, .227, .122], .038, .047],
    [.63, [side * .284, .234, .170], .039, .047], [1, [side * .265, .220, .214], 0, 0]], 14),
]), 'black', detailedRider)
rider.indexedShape('suit stretch panels and knee flex', [0, 0, 0], sides.flatMap(side => [
  contour(torso, -.36, .25, z => side * (1.36 + .24 * Math.sin(z * 6)), .58, .004, 8),
  contour(torso, .035, .265, side * 2.15, .47, .004, 8),
]), 'weave', detailedRider)
rider.indexedShape('full face helmet', [0, 0, 0], [bodySurface(helmet, 40)], 'gunmetal', head)
rider.indexedShape('tinted helmet visor', [0, 0, 0], [contour(helmet, .301, .501, Math.PI, 3.51, .006, 28)], 'visor', head)
rider.indexedShape('chin vents and visor hinge trim', [0, 0, 0], sides.flatMap(side => [
  contour(helmet, .365, .487, side * .80, .33, .006),
  contour(helmet, .213, .384, side * 1.42, .36, .005),
]), 'black', head)
rider.indexedShape('suit accent', [0, 0, 0], [
  contour(torso, -.271, -.123, 0, 2.63, .005, 12),
  ...sides.flatMap(side => [
    contour(torso, -.220, .265, z => side * (1.05 + .25 * Math.sin(z * 8)), .31, .006, 6),
    contour(torso, -.408, .232, z => side * (2.48 + .24 * Math.sin(z * 5.6)), .43, .006, 6),
    limb([[0, [side * .162, .490, -.330], 0, 0], [.21, [side * .199, .460, -.271], .017, .015],
      [.60, [side * .248, .376, -.131], .017, .017], [.86, [side * .275, .319, -.017], .013, .014],
      [1, [side * .287, .289, .047], 0, 0]], 10),
  ]),
], 'accent', detailedRider)
rider.indexedShape('helmet accent', [0, 0, 0], [
  contour(helmet, .156, .355, Math.PI, .22, .006, 6),
  contour(helmet, .331, .395, Math.PI, 2.18, .010, 14),
  ...sides.map(side => contour(helmet, .157, .392, z => side * (2.10 + .24 * Math.sin(z * 8)), .21, .006)),
], 'accent', head)
for (const [name, side] of [['left', -1], ['right', 1]]) {
  const mount = rider.node('rider_forearm_' + name, elbow(side), undefined, detailedRider)
  const sleeve = sampleProfiles([
    [-.045, 0, 0, 0], [.025, .058, -.055, .055], [.26, .056, -.057, .049], [.57, .047, -.053, .036],
    [.80, .038, -.048, .032], [.96, .039, -.041, .035], [1.035, .035, -.037, .033], [1.06, 0, -.004, -.004],
  ], 3)
  rider.indexedShape('race sleeve ' + name, [0, 0, 0], [bodySurface(sleeve, 22)], 'suit', mount)
  rider.indexedShape('elbow and cuff fabric ' + name, [0, 0, 0], [
    contour(sleeve, .10, .53, Math.PI + side * 1.13, .76, .004),
    contour(sleeve, .84, .98, side * .88, .87, .004),
  ], 'weave', mount)
  rider.indexedShape('sleeve accent ' + name, [0, 0, 0], [
    contour(sleeve, .08, .83, Math.PI + side * .46, .62, .006, 6),
    contour(sleeve, .80, .90, Math.PI, 2.4, .005, 10),
    contour(sleeve, .92, 1.027, Math.PI, 2.4, .005, 10),
  ], 'accent', mount)

  const hand = rider.node('rider_hand_' + name, [side * .398, .534, .680], undefined, detailedRider)
  const palm = sampleProfiles([
    [-.089, 0, -.009, -.009], [-.075, .034, -.035, .024], [-.050, .045, -.030, .038],
    [-.013, .053, -.025, .041], [.023, .050, -.024, .038], [.040, .043, -.035, .030], [.051, 0, -.021, -.021],
  ], 3)
  const fingers = Array.from({ length: 4 }, (_, index) => {
    const x = side * (index - 1.5) * .022
    const reach = [.059, .066, .065, .055][index]
    return placed(bodySurface(sampleProfiles([
      [.012, 0, .010, .010], [.023, .011, -.014, .031], [.044, .012, -.033, .026],
      [reach, .009, -.047, .001], [reach + .008, 0, -.033, -.033],
    ], 2), 10), [x, 0, 0])
  })
  const thumb = tube([-side * .036, .003, -.026], [-side * .057, -.022, .009], .016, 10)
  rider.indexedShape('racing glove ' + name, [0, 0, 0], [bodySurface(palm, 18), thumb, ...fingers], 'black', hand)
  rider.indexedShape('glove knuckle panels ' + name, [0, 0, 0], Array.from({ length: 4 }, (_, i) => {
    const x = side * (i - 1.5) * .022
    return tube([x, .028, .031], [x, .025, .046], .007, 10)
  }), 'weave', hand)
  rider.indexedShape('glove accent ' + name, [0, 0, 0], [
    contour(palm, -.056, .028, Math.PI - side * .42, .49),
  ], 'accent', hand)
}
const coarse = rows => rows.filter((_, i) => i % 3 === 0 || i === rows.length - 1)
rider.indexedShape('distant riding silhouette', [0, 0, 0], [
  bodySurface(coarse(torso), 12), placed(bodySurface(coarse(helmet), 12), headOffset),
  neck(8),
  ...sides.flatMap(side => [
    limb(thighs(side), 8, 1), limb(shins(side), 8, 1), limb(upperArm(side), 8, 1),
    tube(elbow(side), [side * .388, .543, .644], .047, 8),
  ]),
], 'suit', distantRider)
rider.indexedShape('distant rider accent', [0, 0, 0], sides.map(side =>
  contour(coarse(torso), -.408, .232, z => side * (2.48 + .24 * Math.sin(z * 5.6)), .43, .006)), 'accent', distantRider)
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

