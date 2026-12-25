import { Buffer, VertexBuffer } from '@babylonjs/core/Buffers/buffer'
import type { Camera } from '@babylonjs/core/Cameras/camera'
import { Constants } from '@babylonjs/core/Engines/constants'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture'
import { Color3 } from '@babylonjs/core/Maths/math.color'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import type { Scene } from '@babylonjs/core/scene'
import { COLORS, PHYSICS, SKILL_BALL } from '../config/defaults.ts'
import type { Point } from '../shared/maps.ts'
import type { Elimination, Skill } from '../shared/protocol.ts'
import type { Art } from './art.ts'

type Pulse = { center: Vector3; age: number; tint: Color3; kind: Skill | 'impact'; yaw: number; seed: number }
const stride = 9 // world position, UV, tint and opacity
const corners = [[-1, -1], [-1, 1], [1, 1], [1, -1]]
const white = new Color3(1, .95, .88)
const east = Vector3.Right(), north = Vector3.Forward(), vertical = Vector3.Up()
const halo = 0, wave = 1, streak = 2, vapor = 3

function atlas(scene: Scene) {
  const texture = new DynamicTexture('pulse atlas', 512, scene, false)
  const ctx = texture.getContext() as CanvasRenderingContext2D
  function feather(tile: number, stops: number[][], x = 128, y = 128, w = 124, h = 124) {
    ctx.setTransform(w, 0, 0, h, (tile % 2) * 256 + x, (tile >> 1) * 256 + y)
    const fade = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
    for (const [stop, alpha] of stops) fade.addColorStop(stop, 'rgba(255,255,255,' + alpha + ')')
    ctx.fillStyle = fade
    ctx.fillRect(-1, -1, 2, 2)
  }
  feather(halo, [[0, 1], [.08, .95], [.24, .52], [.57, .13], [1, 0]])
  feather(wave, [[0, 0], [.55, .02], [.85, .22], [.92, .52], [.94, 1], [.953, .88], [1, 0]])
  feather(streak, [[0, 1], [.34, .9], [.66, .29], [1, 0]])
  for (let i = 0; i < 23; i++) {
    const d = Math.sqrt(i / 22) * 76
    feather(vapor, [[0, .48], [.56, .25], [1, 0]], 128 + d * Math.cos(2.4 * i), 128 + d * Math.sin(2.4 * i), 46, 42)
  }
  ctx.resetTransform()
  texture.hasAlpha = true
  texture.update(false)
  return texture
}

// One additive draw for all riders. Upload only the active quads and keep
// the buffer across rounds even with a large particle preset.
export class RaceEffects {
  readonly mesh: Mesh
  private readonly pulses: Pulse[] = []
  private readonly vertices: Float32Array
  private readonly buffer: Buffer
  private readonly smoke: Color3
  private readonly right = new Vector3()
  private readonly up = new Vector3()
  private readonly normal = new Vector3()
  private readonly center = new Vector3()
  private readonly along = new Vector3()
  private readonly across = new Vector3()
  private count = 0

  constructor(scene: Scene, private readonly preset: Art['explosion']) {
    this.smoke = Color3.FromHexString(preset.smokeColor)
    const capacity = COLORS.length * 2 * Math.max(12, 4 + preset.sparks + preset.smoke)
    this.vertices = new Float32Array(capacity * 4 * stride)
    this.buffer = new Buffer(scene.getEngine(), this.vertices, true, stride)
    const mesh = this.mesh = new Mesh('race pulses', scene)
    mesh.alwaysSelectAsActiveMesh = true
    mesh.isPickable = false
    mesh.hasVertexAlpha = true
    mesh.setVerticesBuffer(this.buffer.createVertexBuffer(VertexBuffer.PositionKind, 0, 3))
    mesh.setVerticesBuffer(this.buffer.createVertexBuffer(VertexBuffer.UVKind, 3, 2))
    mesh.setVerticesBuffer(this.buffer.createVertexBuffer(VertexBuffer.ColorKind, 5, 4))
    mesh.onDisposeObservable.addOnce(() => this.buffer.dispose())
    const indices = []
    for (let i = 0; i < capacity * 4; i += 4) indices.push(i, i + 1, i + 2, i, i + 2, i + 3)
    mesh.setIndices(indices)
    // A partial index range stops inheriting the mesh bounds during alpha sorting.
    mesh.subMeshes[0].setBoundingInfo(mesh.getBoundingInfo())
    mesh.alphaIndex = 1
    const mat = new StandardMaterial('luminous vapor', scene)
    mat.disableLighting = true
    mat.backFaceCulling = false
    mat.emissiveColor.setAll(1)
    mat.alphaMode = Constants.ALPHA_ADD
    mat.diffuseTexture = atlas(scene)
    mat.useAlphaFromDiffuseTexture = true
    mesh.material = mat
    mesh.setEnabled(false)
  }

  private emit(origin: Point, tint: string, kind: Pulse['kind'], yaw: number, seed: number) {
    if (this.pulses.length >= COLORS.length * 2) this.pulses.shift()
    this.pulses.push({ center: new Vector3(origin.x, origin.y, origin.z), age: 0, tint: Color3.FromHexString(tint), kind, yaw, seed })
  }

  explode(event: Elimination) {
    this.emit(event.position, this.preset.color ?? COLORS[(event.color ?? event.team) % COLORS.length], 'impact', 0, event.id)
  }

  skill(rider: Point & { yaw: number }, kind: Skill) {
    this.emit(rider, SKILL_BALL.types[kind].color, kind, rider.yaw, rider.yaw)
  }

  clear() {
    this.pulses.length = 0
    this.mesh.setEnabled(false)
  }

  private quad(tile: number, c: Vector3, u: Vector3, v: Vector3, w: number, h: number, color: Color3, alpha: number) {
    if (alpha <= .002 || w <= 0 || h <= 0) return
    const dest = this.vertices
    let i = this.count++ * 4 * stride
    for (const [x, y] of corners) {
      dest[i++] = c.x + x * w * u.x + y * h * v.x
      dest[i++] = c.y + x * w * u.y + y * h * v.y
      dest[i++] = c.z + x * w * u.z + y * h * v.z
      dest[i++] = (tile % 2) * .5 + (x + 1) * .25
      dest[i++] = (tile >> 1) * .5 + (y + 1) * .25
      dest[i++] = color.r
      dest[i++] = color.g
      dest[i++] = color.b
      dest[i++] = alpha
    }
  }

  private impact(p: Pulse, t: number, opacity: number, particles: boolean) {
    const { ringSize, speed, flash, sparks, smoke } = this.preset
    const { center: pos, age, tint, seed } = p
    const { center, along, across, right, up } = this
    const radius = ringSize * .5 * Math.sqrt(t)
    this.quad(wave, pos, east, north, radius, radius, tint, opacity * (1 - t))
    const flare = Math.max(0, 1 - 2.6 * t) * flash * opacity
    this.quad(halo, pos, right, up, 3.9, 3.9, tint, flare)
    this.quad(halo, pos, right, up, 1.6, 1.6, white, flare)
    this.quad(streak, pos, right, up, 5, .16, white, flare * .74)
    for (let i = 0; i < (particles ? sparks : Math.min(6, sparks)); i++) {
      const phi = i * 2.399 + seed
      const velocity = speed * (.34 + (i * 7 % 17) / 25)
      const x = velocity * Math.cos(phi), z = velocity * Math.sin(phi)
      const y = speed * (.18 + i % 7 * .103)
      center.set(pos.x + x * age, pos.y + (y - age * 7) * age, pos.z + z * age)
      along.set(x, y - age * 14, z)
      Vector3.CrossToRef(this.normal, along, across)
      this.quad(streak, center, along, across.normalize(), .031 - t * .017, .036, i % 5 ? tint : white, opacity)
    }
    if (particles) for (let i = 0; i < smoke; i++) {
      const phi = seed + 2.399 * i, drift = age * (1 + i % 4 * .7)
      center.set(pos.x + Math.cos(phi) * drift, pos.y + age * (1 + i % 3), pos.z + Math.sin(phi) * drift)
      this.quad(vapor, center, right, up, .6 + t * 1.45, .65 + t * 1.65, this.smoke, .31 * opacity)
    }
  }

  private activation(p: Pulse, t: number, opacity: number, particles: boolean) {
    const { center: pos, yaw, tint } = p
    const { center, along, across } = this
    if (p.kind === 'flash') {
      const radius = .6 + Math.sqrt(t) * 3.2
      this.quad(wave, pos, east, north, radius, radius, tint, opacity)
      this.quad(halo, pos, this.right, this.up, 2, 2, white, opacity * (1 - t))
      return
    }
    const jump = p.kind === 'jump'
    const x = Math.sin(yaw), z = Math.cos(yaw)
    along.set(x, 0, z)
    across.set(z, 0, -x)
    center.set(pos.x, pos.y - PHYSICS.halfHeight + .09, pos.z)
    const size = .64 + Math.sqrt(t) * 2.1
    this.quad(wave, center, across, along, size * (jump ? 1 : .62), size, tint, opacity)
    if (!particles) return
    const direction = jump ? vertical : along
    Vector3.CrossToRef(this.normal, direction, across)
    if (across.lengthSquared() < .001) across.copyFrom(this.right)
    else across.normalize()
    for (let i = 0; i < 10; i++) {
      const side = (i % 2 ? -1 : 1) * (.58 + .14 * (i % 5) + t * .48)
      const forward = jump ? Math.cos(i * 2.399) : t * 3 - (i % 5) * .36
      center.set(pos.x + side * z + forward * x, pos.y + (jump ? t * 1.85 : 0) + i % 3 * .23 - .29,
        pos.z - side * x + forward * z)
      this.quad(streak, center, direction, across, jump ? .55 : 1.65, .042, tint, opacity)
    }
  }

  draw(camera: Camera, dt: number, particles: boolean) {
    if (!this.pulses.length) return
    const world = camera.getWorldMatrix().m
    Vector3.FromArrayToRef(world, 0, this.right)
    Vector3.FromArrayToRef(world, 4, this.up)
    Vector3.FromArrayToRef(world, 8, this.normal)
    this.count = 0
    for (let i = this.pulses.length - 1; i >= 0; i--) {
      const p = this.pulses[i]
      p.age += dt
      const duration = p.kind === 'impact' ? this.preset.duration : .44
      const t = p.age / duration
      if (t >= 1) { this.pulses.splice(i, 1); continue }
      const distance = Vector3.Distance(p.center, camera.position)
      if (distance > 185 || distance < .55) continue
      const opacity = (1 - t) * Math.min(1, (distance - .55) * .66, (185 - distance) * .04)
      if (p.kind === 'impact') this.impact(p, t, opacity, particles)
      else this.activation(p, t, opacity, particles)
    }
    this.mesh.setEnabled(this.count > 0)
    if (!this.count) return
    this.buffer.updateDirectly(this.vertices, 0, this.count * 4)
    this.mesh.subMeshes[0].indexCount = this.count * 6
  }
}
