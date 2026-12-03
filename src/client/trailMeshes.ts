import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector'
import { BoundingInfo } from '@babylonjs/core/Culling/boundingInfo'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import '@babylonjs/core/Meshes/thinInstanceMesh'
import type { Scene } from '@babylonjs/core/scene'
import type { Material } from '@babylonjs/core/Materials/material'
import { NEON_LIGHT, PHYSICS as P } from '../config/defaults.ts'
import type { Rider, Trail } from '../shared/protocol.ts'

const CELL = 45
const MATRIX_BYTES = 16 * Float32Array.BYTES_PER_ELEMENT
type Tile = { mesh: Mesh; slots: number[]; transforms: Float32Array; allocated: number; firstChanged: number; lastChanged: number;
  min: Vector3; max: Vector3; boundsDirty: boolean }
type Slot = { tile: Tile; index: number; owner: string }
const geometry = wallGeometry()
function wallGeometry() {
  const positions: number[] = [], colors: number[] = [], indices: number[] = []
  const edge = NEON_LIGHT.wallEdge
  const profile = [[0, edge], [.13, .38], [.34, 1], [.66, 1], [.87, .38], [1, edge]]
  for (const side of [-1, 1]) {
    const base = positions.length / 3
    for (const [t, tint] of profile) {
      for (const z of [0, 1]) positions.push(side * P.wallThickness / 2, t * P.wallHeight, z)
      colors.push(tint, tint, tint, 1, tint, tint, tint, 1)
    }
    for (let j = 0; j < profile.length - 1; j++) {
      const i = base + j * 2
      indices.push(i, i + 1, i + 2, i + 2, i + 1, i + 3)
    }
  }
  for (const y of [0, P.wallHeight]) {
    const i = positions.length / 3
    const x = P.wallThickness / 2
    positions.push(-x, y, 0, x, y, 0, -x, y, 1, x, y, 1)
    for (let corner = 0; corner < 4; corner++) colors.push(edge, edge, edge, 1)
    indices.push(i, i + 1, i + 2, i + 2, i + 1, i + 3)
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
  private readonly tips = new Map<string, { mesh: Mesh; matrix: Matrix }>()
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
  private mesh(name: string, color: number) {
    const mesh = new Mesh(name, this.scene)
    geometry.applyToMesh(mesh)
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
  // A separate dynamic tip follows the presented pose. Confirmed pieces never resize.
  drawTips(riders: readonly Rider[], protectionTick: number, minimumSpeed: number) {
    for (const r of riders) {
      const confirmed = this.ends.get(r.id)
      let tip = this.tips.get(r.id)
      if (!confirmed || !r.alive || r.protectedUntil > protectionTick || r.speed < minimumSpeed || !Number.isFinite(protectionTick)) {
        tip?.mesh.setEnabled(false)
        continue
      }
      const { b } = confirmed
      const fx = Math.sin(r.yaw), fz = Math.cos(r.yaw)
      const dx = r.x + fx * P.trailAnchor.z - b.x, dz = r.z + fz * P.trailAnchor.z - b.z
      const length = Math.hypot(dx, dz)
      if (length < .002 || length > P.trailSpacing * 2.5 || dx * fx + dz * fz < 0) {
        tip?.mesh.setEnabled(false)
        continue
      }
      if (!tip) {
        const mesh = this.mesh('trail tip ' + r.id, confirmed.color ?? confirmed.team)
        mesh.alwaysSelectAsActiveMesh = true
        tip = { mesh, matrix: Matrix.Identity() }
        this.tips.set(r.id, tip)
      }
      Matrix.FromValuesToRef(dz / length, 0, -dx / length, 0, 0, 1, 0, 0,
        dx, Math.max(0, r.y + P.trailAnchor.y) - b.y, dz, 0, b.x, b.y, b.z, 1, tip.matrix)
      tip.mesh.freezeWorldMatrix(tip.matrix)
      tip.mesh.setEnabled(true)
    }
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

