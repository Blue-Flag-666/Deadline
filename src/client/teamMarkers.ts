import type { Camera } from '@babylonjs/core/Cameras/camera'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import type { Scene } from '@babylonjs/core/scene'
import { COLORS } from '../config/defaults.ts'
import type { Rider } from '../shared/protocol.ts'

// A dark border around each chevron keeps it readable over other light walls.
const shape = [
  [-1, .68], [0, .24], [1, .68], [-1, -.1], [0, -.59], [1, -.1],
  [-.83, .46], [0, .08], [.83, .46], [-.83, -.01], [0, -.4], [.83, -.01],
]

export class TeamMarkers {
  readonly mesh: Mesh
  private readonly points = new Float32Array(COLORS.length * shape.length * 3)
  private readonly center = new Vector3()
  constructor(scene: Scene) {
    const mesh = this.mesh = new Mesh('teammate chevrons', scene)
    mesh.alwaysSelectAsActiveMesh = true
    mesh.isPickable = false
    mesh.setEnabled(false)
    const material = new StandardMaterial(mesh.name, scene)
    material.disableLighting = true
    material.emissiveColor.setAll(1)
    material.fogEnabled = false
    material.backFaceCulling = false
    mesh.material = material
    const colors: number[] = [], indices: number[] = []
    for (let i = 0; i < COLORS.length * shape.length; i += 6) {
      const light = i % shape.length !== 0
      for (let j = 0; j < 6; j++) colors.push(...(light ? [.74, .99, 1, 1] : [.015, .068, .115, 1]))
      for (let k = i; k < i + 2; k++) indices.push(k, k + 1, k + 3, k + 3, k + 1, k + 4)
    }
    mesh.setVerticesData(VertexBuffer.PositionKind, this.points, true)
    mesh.setVerticesData(VertexBuffer.ColorKind, colors)
    mesh.setIndices(indices)
  }

  draw(camera: Camera, riders: readonly Rider[], target: Rider) {
    // Face the camera and scale by depth. The normal depth test hides the
    // markers behind track geometry without a per-player ray cast.
    const m = camera.getWorldMatrix().m, eye = camera.position
    const width = Math.max(innerWidth, 1)
    const ratio = Math.max(14, Math.min(25, width * .016)) / width
    let n = 0
    for (const r of riders) {
      if (!r.alive || r.team !== target.team || r.id === target.id) continue
      const p = this.center.set(r.x, r.y + 1.3, r.z)
      const depth = (p.x - eye.x) * m[8] + (p.y - eye.y) * m[9] + (p.z - eye.z) * m[10]
      if (depth < .2) continue
      const size = depth * ratio
      for (let i = 0; i < shape.length; i++) {
        const u = shape[i][0] * size, v = (shape[i][1] + .6) * size
        const bias = i >= 6 ? size * .012 : 0
        this.points[n++] = p.x + u * m[0] + v * m[4] - bias * m[8]
        this.points[n++] = p.y + u * m[1] + v * m[5] - bias * m[9]
        this.points[n++] = p.z + u * m[2] + v * m[6] - bias * m[10]
      }
    }
    this.mesh.setEnabled(n !== 0)
    if (!n) return
    this.mesh.updateVerticesData(VertexBuffer.PositionKind, this.points)
    this.mesh.subMeshes[0].indexCount = n / 3 * 2
  }
}
