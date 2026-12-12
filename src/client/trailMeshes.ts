import { type Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector'
import { BoundingInfo } from '@babylonjs/core/Culling/boundingInfo'
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import '@babylonjs/core/Meshes/thinInstanceMesh'
import type { Scene } from '@babylonjs/core/scene'
import type { Material } from '@babylonjs/core/Materials/material'
import { NEON_LIGHT, PHYSICS as P } from '../config/defaults.ts'
import type { Rider, Trail } from '../shared/protocol.ts'
import type { Arena } from '../shared/maps.ts'
import { trailPoint } from '../shared/physics.ts'

const CELL = 45
const MATRIX_BYTES = 16 * Float32Array.BYTES_PER_ELEMENT
type Tile = { mesh: Mesh; slots: number[]; transforms: Float32Array; allocated: number; firstChanged: number; lastChanged: number;
  min: Vector3; max: Vector3; boundsDirty: boolean }
type Slot = { tile: Tile; index: number; owner: string }
type WallRow = [height: number, tint: number]
const edge = NEON_LIGHT.wallEdge
const wallProfile: WallRow[] = [[0, edge], [.13, .38], [.34, 1], [.66, 1], [.87, .38], [1, edge]]
const geometry = wallGeometry()
const tipGeometry = wallGeometry(wallProfile.flatMap<WallRow>((row, index) => {
  const next = wallProfile[index + 1]
  if (!next) return [row]
  return Array.from({ length: 4 }, (_, part): WallRow => [
    row[0] + (next[0] - row[0]) * part / 4,
    row[1] + (next[1] - row[1]) * part / 4,
  ])
}), [0, .5, .625, .75, .875, 1])
const tipLayout = tipGeometry.positions!
const tireEdge = new Float32Array(tipLayout.length)
// The Vector and Ion rear wheels share this axle position and outer diameter.
for (let i = 0; i < tipLayout.length; i += 3) {
  const height = (tipLayout[i + 1] / P.wallHeight - .5) * .84
  tireEdge[i] = tipLayout[i]
  tireEdge[i + 1] = -.083 + height
  tireEdge[i + 2] = -.87 - Math.sqrt(.44 ** 2 - height ** 2)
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
      tile.transforms.copyWithin(index * 16, previous * 16, (previous + 1) * 16)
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
    const data = dynamic ? tipGeometry : geometry
    data.applyToMesh(mesh, dynamic)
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
        tile = { mesh, slots: [], transforms: new Float32Array(16 * 32), allocated: 0, firstChanged: Infinity, lastChanged: -1,
          min: new Vector3(x * CELL, 0, z * CELL), max: new Vector3((x + 1) * CELL, 3, (z + 1) * CELL), boundsDirty: true }
        this.tiles.set(key, tile)
      }
      const index = tile.slots.length
      if (index * 16 >= tile.transforms.length) {
        const larger = new Float32Array(tile.transforms.length * 2)
        larger.set(tile.transforms)
        tile.transforms = larger
      }
      const minX = Math.min(a.x, b.x) - .2, minZ = Math.min(a.z, b.z) - .2
      const maxX = Math.max(a.x, b.x) + .2, maxZ = Math.max(a.z, b.z) + .2
      const maxY = Math.max(a.y, b.y) + P.wallHeight
      if (minX < tile.min.x || minZ < tile.min.z || maxX > tile.max.x || maxZ > tile.max.z || maxY > tile.max.y) {
        tile.min.minimizeInPlaceFromFloats(minX, 0, minZ)
        tile.max.maximizeInPlaceFromFloats(maxX, maxY, maxZ)
        tile.boundsDirty = true
      }
      tile.transforms.set([dz / length, 0, -dx / length, 0, 0, 1, 0, 0,
        dx, b.y - a.y, dz, 0, a.x, a.y, a.z, 1], index * 16)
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
  drawTips(riders: readonly Rider[], protectionTick: number, minimumSpeed: number, bodyMatrix: (id: string) => Matrix, arena?: Arena) {
    let uploadedBytes = 0
    for (const r of riders) {
      const confirmed = this.ends.get(r.id)
      let tip = this.tips.get(r.id)
      if (!confirmed || !r.alive || r.protectedUntil > protectionTick || r.speed < minimumSpeed || !Number.isFinite(protectionTick)) {
        tip?.mesh.setEnabled(false)
        continue
      }
      const { a, b } = confirmed
      const fx = Math.sin(r.yaw), fz = Math.cos(r.yaw)
      const { x: anchorX, y: anchorY, z: anchorZ } = trailPoint(arena, r)
      const dx = anchorX - b.x, dz = anchorZ - b.z
      const bridge = Math.hypot(dx, dz) <= P.trailSpacing * 2.5 && dx * fx + dz * fz > .015
      if (!tip) {
        const mesh = this.mesh('trail tip ' + r.id, confirmed.color ?? confirmed.team, true)
        mesh.alwaysSelectAsActiveMesh = true
        tip = { mesh, positions: new Float32Array(tipLayout.length) }
        this.tips.set(r.id, tip)
      }
      const span = Math.hypot(b.x - a.x, b.z - a.z)
      const sideX = (b.z - a.z) / span, sideZ = (a.x - b.x) / span
      const matrix = bodyMatrix(r.id)
      const vertex = this.tipVertex
      const positions = tip.positions
      for (let i = 0; i < positions.length; i += 3) {
        const station = tipLayout[i + 2]
        const side = tipLayout[i], height = tipLayout[i + 1]
        if (station > .5) {
          Vector3.TransformCoordinatesFromFloatsToRef(tireEdge[i], tireEdge[i + 1], tireEdge[i + 2], matrix, vertex)
          const startX = anchorX + fz * side, startZ = anchorZ - fx * side
          const startY = anchorY + height
          const t = (station - .5) * 2
          // Ease sideways and vertically along the bike's direction so the bridge has no hard shoulder.
          const ease = t * t * (3 - 2 * t)
          const offsetX = vertex.x - startX, offsetZ = vertex.z - startZ
          const forward = (offsetX * fx + offsetZ * fz) * (t - ease)
          vertex.set(startX + offsetX * ease + fx * forward,
            startY + (Math.max(0, vertex.y) - startY) * ease,
            startZ + offsetZ * ease + fz * forward)
        } else if (station === 0 && bridge) {
          vertex.set(b.x + sideX * side, b.y + height, b.z + sideZ * side)
        } else {
          vertex.set(anchorX + fz * side, anchorY + height, anchorZ - fx * side)
        }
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
      const { mesh, transforms, slots } = tile
      const first = tile.firstChanged
      const count = Math.min(tile.lastChanged + 1, slots.length) - first
      tile.firstChanged = Infinity
      tile.lastChanged = -1
      if (!slots.length) { mesh.setEnabled(false); continue }
      if (tile.allocated !== transforms.length) {
        mesh.thinInstanceSetBuffer('matrix', transforms, 16, false)
        tile.allocated = transforms.length
        uploadedBytes += transforms.byteLength
      } else if (count > 0) {
        // Babylon interprets numeric length and offset in matrix slots.
        mesh.thinInstancePartialBufferUpdate('matrix', count, first)
        uploadedBytes += count * MATRIX_BYTES
      }
      mesh.thinInstanceCount = slots.length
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

