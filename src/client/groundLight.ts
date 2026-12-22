import { VertexBuffer } from '@babylonjs/core/Buffers/buffer'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture'
import { Color3 } from '@babylonjs/core/Maths/math.color'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import type { Scene } from '@babylonjs/core/scene'
import { COLORS, PHYSICS } from '../config/defaults.ts'
import { bowlSlope, rampSurface, type Arena } from '../shared/maps.ts'
import type { Rider } from '../shared/protocol.ts'

const tints = COLORS.map(hex => Color3.FromHexString(hex))
const seats = COLORS.length
const corners = [[-1, -1], [-1, 1], [1, 1], [1, -1]]

// A single translucent mesh gives every tire contact shadow and colored
// spill, including low quality where shadow maps and bloom are disabled.
export class GroundLight {
  readonly mesh: Mesh
  private readonly positions = new Float32Array(seats * 4 * 3)
  private readonly colors = new Float32Array(seats * 4 * 4)
  private readonly tint = new Color3()
  private readonly up = new Vector3()
  private readonly forward = new Vector3()
  private readonly right = new Vector3()

  constructor(scene: Scene) {
    const mesh = this.mesh = new Mesh('wheel light', scene)
    mesh.alwaysSelectAsActiveMesh = true
    mesh.isPickable = false
    mesh.hasVertexAlpha = true
    mesh.setVerticesData(VertexBuffer.PositionKind, this.positions, true)
    mesh.setVerticesData(VertexBuffer.ColorKind, this.colors, true)
    const uv: number[] = [], indices: number[] = []
    for (let i = 0; i < seats * 4; i += 4) {
      uv.push(0, 0, 0, 1, 1, 1, 1, 0)
      indices.push(i, i + 1, i + 2, i, i + 2, i + 3)
    }
    mesh.setVerticesData(VertexBuffer.UVKind, uv)
    mesh.setIndices(indices)
    const mat = new StandardMaterial('underbody reflection', scene)
    mat.disableLighting = true
    mat.emissiveColor.setAll(1)
    mat.useAlphaFromDiffuseTexture = true
    mat.backFaceCulling = false
    const texture = new DynamicTexture('tire contact', 256, scene, true)
    const ctx = texture.getContext() as CanvasRenderingContext2D
    const patch = (x: number, z: number, width: number, length: number, value: number, opacity: number) => {
      ctx.setTransform(width, 0, 0, length, x, z)
      const fade = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
      for (const [stop, strength] of [[0, 1], [.42, .38], [1, 0]]) {
        fade.addColorStop(stop, 'rgba(' + [value, value, value, opacity * strength].join(',') + ')')
      }
      ctx.fillStyle = fade
      ctx.fillRect(-1, -1, 2, 2)
    }
    patch(128, 128, 98, 119, 0, .93)
    for (const side of [-1, 1]) {
      patch(128 + side * 30, 128, 94, 116, 255, .22)
      const z = 128 + side * 48
      patch(128, z, 103, 46, 255, .38)
      patch(128, z, 41, 19, 0, .93)
    }
    ctx.resetTransform()
    texture.hasAlpha = true
    texture.update()
    mat.diffuseTexture = texture
    mesh.material = mat
  }

  update(riders: readonly Rider[], arena: Arena, lightPulses?: Float32Array) {
    const { up, forward, right, positions, colors, tint } = this
    let vertex = 0
    for (let i = 0; i < riders.length; i++) {
      const rider = riders[i]
      if (!rider.alive) continue
      const { x, z, yaw } = rider
      const surface = rampSurface(arena, x, z)
      const base = rider.y - PHYSICS.halfHeight
      const y = rider.grounded ? base : surface.y
      if (base - y > 2 || base < y - .05) continue
      const gx = arena.bowlDepth ? bowlSlope(arena, x, z, 1, 0) : 0
      const gz = arena.bowlDepth ? bowlSlope(arena, x, z, 0, 1) : surface.gradient
      up.set(-gx, 1, -gz).normalize()
      const fx = Math.sin(yaw), fz = Math.cos(yaw)
      forward.set(fx, fx * gx + fz * gz, fz).normalize()
      Vector3.CrossToRef(up, forward, right)
      // Only tint the spill. Alpha also controls the tire shadows and fade above the track.
      tints[rider.color ?? rider.team].scaleToRef(lightPulses?.[i] ?? 1, tint)
      const lift = arena.bowlDepth ? .045 : .026
      for (const [u, v] of corners) {
        const dx = u * 1.8, dz = v * 2.3
        positions[vertex * 3] = x + dx * right.x + dz * forward.x + lift * up.x
        positions[vertex * 3 + 1] = y + dx * right.y + dz * forward.y + lift * up.y
        positions[vertex * 3 + 2] = z + dx * right.z + dz * forward.z + lift * up.z
        tint.toArray(colors, vertex * 4)
        colors[vertex * 4 + 3] = Math.min(1, 1 - (base - y) * .5)
        vertex++
      }
    }
    this.mesh.setEnabled(vertex > 0)
    if (!vertex) return
    positions.fill(0, vertex * 3)
    this.mesh.updateVerticesData(VertexBuffer.PositionKind, positions)
    this.mesh.updateVerticesData(VertexBuffer.ColorKind, colors)
  }
}
