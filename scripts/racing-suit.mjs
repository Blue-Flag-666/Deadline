// A single level surface blends the pelvis, shoulders and limbs without overlapping shells.
function blend(a, b, width) {
  const overlap = Math.max(0, width - Math.abs(a - b))
  return Math.min(a, b) - overlap * overlap / (4 * width)
}

function segment([x0, y0, z0, r0], [x1, y1, z1, r1]) {
  const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0
  const length2 = dx * dx + dy * dy + dz * dz
  const dr = r1 - r0
  const slope = dr / Math.sqrt(length2 - dr * dr)
  return (x, y, z) => {
    x -= x0
    y -= y0
    z -= z0
    // A changing radius shifts the closest sphere along the axis of the limb.
    const projection = (dx * x + dy * y + dz * z) / length2
    const radial2 = (x * x + y * y + z * z) / length2 - projection * projection
    const t = Math.max(0, Math.min(1, projection + slope * Math.sqrt(Math.max(0, radial2))))
    return Math.hypot(x - t * dx, y - t * dy, z - t * dz) - r0 - t * (r1 - r0)
  }
}

function chain(sections) {
  const segments = sections.slice(1).map((end, i) => segment(sections[i], end))
  return (x, y, z) => {
    let d = Infinity
    for (const part of segments) d = Math.min(d, part(x, y, z))
    return d
  }
}

export function suitField(leg, arm) {
  const stations = sections => sections.slice(1, -1).map(([, center, width, depth]) => [...center, (width + depth) / 2])
  const legs = chain(stations(leg))
  const arms = chain(stations(arm))
  const neck = segment([0, .639, .22, .086], [0, .685, .301, .065])
  // Flatten the chest and seat along the local vertical, leaving a tapered waist.
  const spine = chain([
    [0, .492 * 1.31, -.354, .137], [0, .522 * 1.31, -.25, .139],
    [0, .561 * 1.31, -.116, .144], [0, .604 * 1.31, .035, .163],
    [0, .627 * 1.31, .146, .178], [0, .63 * 1.31, .209, .157],
  ])
  return (x, y, z) => {
    x = Math.abs(x)
    const body = blend(spine(x, y * 1.31, z), neck(x, y, z), .057)
    const seated = blend(body, legs(x, y, z), .082)
    return blend(seated, arms(x, y, z), .062)
  }
}

// Blend broadly at the roots but keep a crease between the curled fingers.
export function gloveField(fingers, thumb) {
  const palm = chain([[0, -.012, -.123, .038], [0, .001, -.081, .043], [0, .003, -.054, .046]])
  const digits = fingers.map(chain), thenar = chain(thumb)
  return (x, y, z) => {
    let hand = palm(x, y * 1.65, z * 1.65)
    hand = blend(hand, thenar(x, y, z), .016)
    let tips = Infinity
    for (const finger of digits) tips = blend(tips, finger(x, y, z), .001)
    return blend(hand, tips, .018)
  }
}

function normalAt(field, [x, y, z], h) {
  const a = field(x + h, y, z) - field(x - h, y, z)
  const b = field(x, y + h, z) - field(x, y - h, z)
  const c = field(x, y, z + h) - field(x, y, z - h)
  const length = Math.hypot(a, b, c)
  return [a / length, b / length, c / length]
}

// Surface nets place one vertex in each cell cut by the suit, then join the four
// adjacent cells around every edge where the signed distance changes sign.
export function suitMesh(field, step, size = [.8, 1.1, 1.12], minY = -.15, minZ = -.6) {
  const [nx, ny, nz] = size.map(length => Math.ceil(length / step))
  const strides = [1, nx, nx * ny]
  const samples = new Float32Array(nx * ny * nz)
  const cells = new Int32Array(samples.length).fill(-1)
  const positions = [], triangles = []
  const offsets = Array.from({ length: 8 }, (_, i) => (i & 1) + ((i >> 1) & 1) * nx + (i >> 2) * nx * ny)
  const edges = []
  for (let i = 0; i < 8; i++) for (let axis = 0; axis < 3; axis++) {
    if (!(i & (1 << axis))) edges.push([i, axis])
  }
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const id = i + nx * (j + ny * k)
    samples[id] = field((i - nx / 2) * step, j * step + minY, k * step + minZ)
  }
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const id = i + nx * (j + ny * k)
    if (Math.abs(samples[id]) > step * 2.5) continue
    const sum = [0, 0, 0]
    let count = 0
    for (const [corner, axis] of edges) {
      const a = samples[id + offsets[corner]], b = samples[id + offsets[corner] + strides[axis]]
      if ((a < 0) === (b < 0)) continue
      sum[0] += corner & 1
      sum[1] += (corner >> 1) & 1
      sum[2] += corner >> 2
      sum[axis] += a / (a - b)
      count++
    }
    if (!count) continue
    const p = cells[id] = positions.length
    positions.push([(i - nx / 2 + sum[0] / count) * step, (j + sum[1] / count) * step + minY, (k + sum[2] / count) * step + minZ])
    for (let axis = 0; axis < 3; axis++) {
      if ((samples[id] < 0) === (samples[id + strides[axis]] < 0)) continue
      const u = strides[(axis + 1) % 3], v = strides[(axis + 2) % 3]
      const a = cells[id - u], b = cells[id - u - v], c = cells[id - v]
      if (Math.min(a, b, c) < 0) throw new Error('Suit exceeds sampling bounds')
      if (samples[id] < 0) triangles.push([p, a, b], [p, b, c])
      else triangles.push([p, c, b], [p, b, a])
    }
  }
  const neighbors = positions.map(() => new Set())
  for (const [a, b, c] of triangles) {
    neighbors[a].add(b).add(c)
    neighbors[b].add(a).add(c)
    neighbors[c].add(a).add(b)
  }
  let points = positions
  for (let pass = 0; pass < 4; pass++) {
    points = points.map((point, i) => point.map((value, axis) => {
      let sum = 0
      for (const n of neighbors[i]) sum += points[n][axis]
      return value * .5 + .5 * sum / neighbors[i].size
    }))
  }
  let normals = points.map(point => normalAt(field, point, Math.min(.009, step * .75)))
  for (let pass = 0; pass < 3; pass++) {
    normals = normals.map((normal, i) => {
      const sum = normal.slice()
      for (const n of neighbors[i]) for (let axis = 0; axis < 3; axis++) sum[axis] += normals[n][axis]
      const length = Math.hypot(...sum)
      return sum.map(value => value / length)
    })
  }
  return { positions: points, normals, triangles }
}
