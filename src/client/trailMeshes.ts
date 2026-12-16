import { type Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector'
import { BoundingInfo } from '@babylonjs/core/Culling/boundingInfo'
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import type { Scene } from '@babylonjs/core/scene'
import type { Material } from '@babylonjs/core/Materials/material'
import { NEON_LIGHT, PHYSICS as P } from '../config/defaults.ts'
import type { Rider, Trail, TrailPoint } from '../shared/protocol.ts'
const CELL = 45
type Tile = { mesh: Mesh; slots: number[]; positions: Float32Array; allocated: number; firstChanged: number; lastChanged: number;
  min: Vector3; max: Vector3; boundsDirty: boolean }
type Slot = { tile: Tile; index: number; owner: string }
type WallRow = [height: number, tint: number]
const edge = NEON_LIGHT.wallEdge
const wallProfile: WallRow[] = [[0, edge], [.13, .38], [.34, 1], [.66, 1], [.87, .38], [1, edge]]
const geometry = wallGeometry()
const layout = geometry.positions!
const stride = layout.length
const worldUp = { x: 0, y: 1, z: 0 }
function section(out: Float32Array, i: number, p: TrailPoint, side: number, height: number, sx: number, sz: number) {
  const up = p.up ?? worldUp
  out[i] = p.x + (p.right?.x ?? sx) * side + up.x * height
  out[i + 1] = p.y + (p.right?.y ?? 0) * side + up.y * height
  out[i + 2] = p.z + (p.right?.z ?? sz) * side + up.z * height
}

// Each end has its own basis, so a turning wall cannot use a single affine
// instance matrix. Batch by tile and upload only changed vertex ranges.
function allocateTile(mesh: Mesh, positions: Float32Array) {
  const count = positions.length / stride
  const colors = new Float32Array(count * geometry.colors!.length)
  const indices = new Uint32Array(count * geometry.indices!.length)
  for (let k = 0; k < count; k++) {
    colors.set(geometry.colors!, k * geometry.colors!.length)
    for (let i = 0; i < geometry.indices!.length; i++) {
      indices[k * geometry.indices!.length + i] = k * stride / 3 + geometry.indices![i]
    }
  }
  mesh.setVerticesData(VertexBuffer.PositionKind, positions, true)
  mesh.setVerticesData(VertexBuffer.ColorKind, colors)
  mesh.setIndices(indices)
}
const tipGeometry = wallGeometry(wallProfile.flatMap<WallRow>((row, index) => {
  const next = wallProfile[index + 1]
  if (!next) return [row]
  return Array.from({ length: 4 }, (_, part): WallRow => [
    row[0] + (next[0] - row[0]) * part / 4,
    row[1] + (next[1] - row[1]) * part / 4,
  ])
}), [0, .5, 1])
const tipLayout = tipGeometry.positions!
const rearRadius = .44
const tireInset = new Float32Array(tipLayout.length / 3)
// Fit the leading edge around the tire in bike-local coordinates.
for (let i = 0; i < tipLayout.length; i += 3) {
  const height = (tipLayout[i + 1] / P.wallHeight - .5) * .84
  tireInset[i / 3] = rearRadius - Math.sqrt(rearRadius ** 2 - height ** 2)
}

function wallGeometry(profile = wallProfile, stations = [0, 1]) {
  const positions: number[] = [], colors: number[] = [], indices: number[] = []
  for (const side of [-1, 1]) {
    const base = positions.length / 3
    for (const [t, tint] of profile) {
      for (const z of stations) {
        positions.push(side * P.wallThickness / 2, t * P.wallHeight, z)
        colors.push(tint, tint, tint, 1)
      }
    }
    for (let j = 0; j < profile.length - 1; j++) {
      for (let k = 0; k < stations.length - 1; k++) {
        const i = base + j * stations.length + k
        const next = i + stations.length
        indices.push(i, i + 1, next, next, i + 1, next + 1)
      }
    }
  }
  for (const y of [0, P.wallHeight]) {
    const base = positions.length / 3
    const x = P.wallThickness / 2
    for (const z of stations) {
      positions.push(-x, y, z, x, y, z)
      colors.push(edge, edge, edge, 1, edge, edge, edge, 1)
    }
    for (let k = 0; k < stations.length - 1; k++) {
      const i = base + k * 2
      indices.push(i, i + 1, i + 2, i + 2, i + 1, i + 3)
    }
  }
  const result = new VertexData()
  result.positions = positions
  result.colors = colors
  result.indices = indices
  const normals: number[] = []
  VertexData.ComputeNormals(positions, indices, normals)
  result.normals = normals
  return result
}
export class TrailMeshes {
  private readonly tiles = new Map<string, Tile>()
  private readonly segments = new Map<number, Slot>()
  private readonly owners = new Map<string, Set<number>>()
  private readonly removedOwners = new Map<string, number>()
  private readonly ends = new Map<string, Trail>()
  private readonly tips = new Map<string, { mesh: Mesh; positions: Float32Array }>()
  private readonly tipVertex = new Vector3()
  private readonly dirty = new Set<Tile>()
  latest = 0
  private removed = 0
  constructor(private scene: Scene, private material: (team: number) => Material) {
    const restore = scene.getEngine().onContextRestoredObservable.add(() => {
      for (const tile of this.tiles.values()) {
        tile.allocated = 0
        this.dirty.add(tile)
      }
    })
    scene.onDisposeObservable.addOnce(() => restore.remove())
  }
  clear() {
    for (const tile of this.tiles.values()) tile.mesh.dispose()
    for (const tip of this.tips.values()) tip.mesh.dispose()
    this.tiles.clear()
    this.segments.clear()
    this.owners.clear()
    this.removedOwners.clear()
    this.ends.clear()
    this.tips.clear()
    this.dirty.clear()
    this.latest = this.removed = 0
  }
  private removeSegment(id: number, { tile, index, owner }: Slot) {
    const last = tile.slots.pop()!
    if (last !== id) {
      const previous = tile.slots.length
      tile.positions.copyWithin(index * stride, previous * stride, (previous + 1) * stride)
      tile.slots[index] = last
      this.segments.get(last)!.index = index
      this.markChanged(tile, index)
    }
    this.dirty.add(tile)
    this.segments.delete(id)
    if (this.ends.get(owner)?.id === id) this.ends.delete(owner)
    const owned = this.owners.get(owner)
    owned?.delete(id)
    if (!owned?.size) this.owners.delete(owner)
  }
  private markChanged(tile: Tile, index: number) {
    tile.firstChanged = Math.min(tile.firstChanged, index)
    tile.lastChanged = Math.max(tile.lastChanged, index)
    this.dirty.add(tile)
  }
  private mesh(name: string, color: number, dynamic = false) {
    const mesh = new Mesh(name, this.scene)
    if (dynamic) tipGeometry.applyToMesh(mesh, true)
    mesh.material = this.material(color)
    mesh.isPickable = false
    return mesh
  }
  update(segments: Trail[], removed: number, full: boolean, removedOwners: Record<string, number> = {}) {
    if (full) this.clear()
    if (removed > this.removed) {
      for (const [id, slot] of this.segments) {
        if (id > removed) break
        this.removeSegment(id, slot)
      }
      this.removed = removed
      this.latest = Math.max(this.latest, removed)
    }
    for (const [owner, cutoff] of Object.entries(removedOwners)) {
      if (cutoff <= (this.removedOwners.get(owner) ?? 0)) continue
      this.removedOwners.set(owner, cutoff)
      for (const id of this.owners.get(owner) ?? []) {
        if (id > cutoff) break
        this.removeSegment(id, this.segments.get(id)!)
      }
    }
    for (const trail of segments) {
      if (trail.id <= this.latest) continue
      this.latest = trail.id
      if (trail.id <= (this.removedOwners.get(trail.owner) ?? 0)) continue
      const { a, b } = trail
      const dx = b.x - a.x, dz = b.z - a.z, length = Math.hypot(dx, dz)
      if (length < .00001) continue
      const x = Math.floor(a.x / CELL), z = Math.floor(a.z / CELL)
      const color = trail.color ?? trail.team
      const key = color + ':' + x + ':' + z
      let tile = this.tiles.get(key)
      if (!tile) {
        const mesh = this.mesh('tail ' + key, color)
        mesh.setEnabled(false)
        mesh.doNotSyncBoundingInfo = true
        tile = { mesh, slots: [], positions: new Float32Array(stride * 8), allocated: 0, firstChanged: Infinity, lastChanged: -1,
          min: new Vector3(x * CELL, 0, z * CELL), max: new Vector3((x + 1) * CELL, 3, (z + 1) * CELL), boundsDirty: true }
        this.tiles.set(key, tile)
      }
      const index = tile.slots.length
      if (index * stride >= tile.positions.length) {
        const larger = new Float32Array(tile.positions.length * 2)
        larger.set(tile.positions)
        tile.positions = larger
      }
      for (let i = 0; i < stride; i += 3) {
        section(tile.positions, index * stride + i, layout[i + 2] ? b : a,
          layout[i], layout[i + 1], dz / length, -dx / length)
      }
      const pad = P.wallHeight + P.wallThickness
      for (const p of [a, b]) {
        tile.min.minimizeInPlaceFromFloats(p.x - pad, p.y - pad, p.z - pad)
        tile.max.maximizeInPlaceFromFloats(p.x + pad, p.y + pad, p.z + pad)
      }
      tile.boundsDirty = true
      tile.slots.push(trail.id)
      this.segments.set(trail.id, { tile, index, owner: trail.owner })
      this.ends.set(trail.owner, trail)
      let owned = this.owners.get(trail.owner)
      if (!owned) this.owners.set(trail.owner, owned = new Set())
      owned.add(trail.id)
      this.markChanged(tile, index)
    }
  }
  // Keep the wheel fitting on the presented pose while only the bridge follows new samples.
  drawTips(riders: readonly Rider[], protectionTick: number, minimumSpeed: number, bodyMatrix: (id: string) => Matrix) {
    let uploadedBytes = 0
    for (const r of riders) {
      const confirmed = this.ends.get(r.id)
      let tip = this.tips.get(r.id)
      if (!confirmed || !r.alive || r.protectedUntil > protectionTick || r.speed < minimumSpeed || !Number.isFinite(protectionTick)) {
        tip?.mesh.setEnabled(false)
        continue
      }
      const { a, b } = confirmed
      const matrix = bodyMatrix(r.id)
      const vertex = this.tipVertex
      Vector3.TransformCoordinatesFromFloatsToRef(0, P.trailAnchor.y, P.trailAnchor.z, matrix, vertex)
      const bridge = Math.hypot(vertex.x - b.x, vertex.y - b.y, vertex.z - b.z) <= P.trailSpacing * 3
      if (!tip) {
        const mesh = this.mesh('trail tip ' + r.id, confirmed.color ?? confirmed.team, true)
        mesh.alwaysSelectAsActiveMesh = true
        tip = { mesh, positions: new Float32Array(tipLayout.length) }
        this.tips.set(r.id, tip)
      }
      const span = Math.hypot(b.x - a.x, b.z - a.z)
      const sideX = (b.z - a.z) / span, sideZ = (a.x - b.x) / span
      const positions = tip.positions
      for (let i = 0; i < positions.length; i += 3) {
        const station = tipLayout[i + 2]
        const side = tipLayout[i], height = tipLayout[i + 1]
        if (station === 0 && bridge) {
          section(positions, i, b, side, height, sideX, sideZ)
          continue
        }
        const inset = station === 1 ? tireInset[i / 3] : 0
        Vector3.TransformCoordinatesFromFloatsToRef(side, P.trailAnchor.y + height,
          P.trailAnchor.z + inset, matrix, vertex)
        vertex.toArray(positions, i)
      }
      tip.mesh.geometry!.updateVerticesDataDirectly(VertexBuffer.PositionKind, positions, 0)
      tip.mesh.setEnabled(true)
      uploadedBytes += positions.byteLength
    }
    return uploadedBytes
  }
  flush() {
    let uploadedBytes = 0
    for (const tile of this.dirty) {
      const { mesh, positions, slots } = tile
      const first = tile.firstChanged
      const count = Math.min(tile.lastChanged + 1, slots.length) - first
      tile.firstChanged = Infinity
      tile.lastChanged = -1
      if (!slots.length) { mesh.setEnabled(false); continue }
      if (tile.allocated !== positions.length) {
        allocateTile(mesh, positions)
        tile.allocated = positions.length
        uploadedBytes += positions.byteLength
      } else if (count > 0) {
        const range = positions.subarray(first * stride, (first + count) * stride)
        mesh.geometry!.updateVerticesDataDirectly(VertexBuffer.PositionKind, range, first * stride)
        uploadedBytes += range.byteLength
      }
      mesh.subMeshes[0].indexCount = slots.length * geometry.indices!.length
      if (tile.boundsDirty) {
        mesh.setBoundingInfo(new BoundingInfo(tile.min, tile.max))
        tile.boundsDirty = false
      }
      mesh.setEnabled(true)
    }
    this.dirty.clear()
    return uploadedBytes
  }
}

