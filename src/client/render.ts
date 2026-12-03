import { Engine } from '@babylonjs/core/Engines/engine'
import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine'
import type { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine'
import '@babylonjs/core/Engines/Extensions/engine.query'
import { EngineInstrumentation } from '@babylonjs/core/Instrumentation/engineInstrumentation'
import type { PerfCounter } from '@babylonjs/core/Misc/perfCounter'
import { Scene } from '@babylonjs/core/scene'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color'
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector'
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight'
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight'
import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator'
import '@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent'
import { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { SceneInstrumentation } from '@babylonjs/core/Instrumentation/sceneInstrumentation'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { TransformNode } from '@babylonjs/core/Meshes/transformNode'
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder'
import { CreateTorus } from '@babylonjs/core/Meshes/Builders/torusBuilder'
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder'
import { CreateGround } from '@babylonjs/core/Meshes/Builders/groundBuilder'
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder'
import { CAMERA, COLORS, PHYSICS as P, POWERTRAIN, SKILL_BALL, TICK_HZ } from '../config/defaults.ts'
import type { Arena, Point, Ramp } from '../shared/maps.ts'
import type { Elimination, Rider, Skill, SkillBall, Trail } from '../shared/protocol.ts'
import { clamp } from '../shared/physics.ts'
import type { Art } from './art.ts'
import { TrailMeshes } from './trailMeshes.ts'

export type Graphics = { scale: number; bloom: boolean; shadows: boolean; particles: boolean; dynamic: boolean;
  fps: number; fov: number; shake: boolean; speedFx: boolean; backend: 'auto' | 'webgl' | 'webgpu' }
export type RenderTiming = { drawCalls: number; trailUploadMs: number; trailUploadBytes: number; sceneSubmitMs: number;
  gpuFrameMs?: number; gpuPassMs?: number }
type Bike = { root: TransformNode; body: TransformNode; wheels: TransformNode[]; yaw: number; grounded: boolean; suspension: number;
  cockpit: Vector3; grips?: { left: Vector3; right: Vector3 }; steering?: TransformNode; color: string;
  shadowCasters: Mesh[]; runningLights?: StandardMaterial; lightColor: Color3; brakeLight?: StandardMaterial; brakeGlow: number;
  flames?: Mesh[]; hands?: { root: TransformNode; arms: RiderArm[] }; driver?: BikeDriver }
type BikeDriver = { root: TransformNode; detail: TransformNode; low?: TransformNode; distant: boolean;
  arms: { pivot: TransformNode; grip: Vector3; direction: Vector3 }[] }
type RiderArm = { hand: TransformNode; sleeve: TransformNode; grip: Vector3; elbow: Vector3; wrist: Vector3;
  wristYaw: number }
type FxParticles = { mesh: Mesh; transforms: Float32Array; velocities: Vector3[] }
type Fx = { age: number; bits?: FxParticles; smoke?: FxParticles; ring: Mesh; lamp: Mesh }
type BallVisual = { root: TransformNode; shell: Mesh; core: Mesh; ring: Mesh; mark: TransformNode; bars: Mesh[]; y: number; skill?: Skill }
const tailLightColor = Color3.FromHexString('#681a25')
const brakeLightColor = Color3.FromHexString('#ff5661')

export class View {
  readonly scene: Scene
  readonly camera: FreeCamera
  readonly art: Art
  private readonly instrumentation: SceneInstrumentation
  private readonly gpuCounter?: PerfCounter
  private gpuTimingCount = 0
  private arena?: Arena
  private level: (Mesh | TransformNode)[] = []
  private bikes = new Map<string, Bike>()
  private tails: TrailMeshes
  private materials = new Map<string, StandardMaterial>()
  private glow?: GlowLayer
  private shadow?: ShadowGenerator
  private sun: DirectionalLight
  private boundary?: { mesh: Mesh; positions: Float32Array }
  private boundaryRadius = -1
  private boundaryWall?: Mesh
  private boundaryTexture?: DynamicTexture
  private effects: Fx[] = []
  private skillBalls = new Map<string, BallVisual>()
  private camAt = new Vector3(0, 0, 0)
  private camFrom = new Vector3(0, 4, -10)
  private lastTarget?: string
  private lastCameraMode = ''
  private shake = 0
  private frameSum = 0
  private samples = 0
  private dynamicScale = 1
  private resolutionTarget = 0
  private resolutionProbe?: { scale: number; mean: number }
  private rejectedResolutionMean?: number
  private bikeModel?: Awaited<ReturnType<typeof import('@babylonjs/core/Loading/sceneLoader').LoadAssetContainerAsync>>
  private driverModel?: View['bikeModel']
  modelSource = 'builtin'
  arenaModelSource = 'builtin'
  private arenaModel?: View['bikeModel']
  private levelRevision = 0
  private readonly graphics: Graphics
  constructor(readonly engine: AbstractEngine, art: Art, graphics: Graphics, measureGpu: boolean) {
    this.graphics = { ...graphics }
    this.art = art
    this.scene = new Scene(engine)
    this.instrumentation = new SceneInstrumentation(this.scene)
    if (measureGpu && engine.getCaps().timerQuery) {
      if (engine.isWebGPU) {
        const gpu = engine as WebGPUEngine
        // Standard WebGPU implementations expose render-pass timestamps.
        gpu.enableGPUTimingMeasurements = true
        this.gpuCounter = gpu.gpuTimeInFrameForMainPass?.counter
      } else {
        const gpu = new EngineInstrumentation(engine)
        gpu.captureGPUFrameTime = true
        this.gpuCounter = gpu.gpuFrameTimeCounter
      }
    }
    this.tails = new TrailMeshes(this.scene, team => {
      const material = this.mat('light wall', COLORS[team % COLORS.length], .25)
      material.disableLighting = true
      return material
    })
    const restoreParticles = engine.onContextRestoredObservable.add(() => {
      for (const { bits, smoke } of this.effects) {
        if (bits) bits.mesh.thinInstanceSetBuffer('matrix', bits.transforms, 16, false)
        if (smoke) smoke.mesh.thinInstanceSetBuffer('matrix', smoke.transforms, 16, false)
      }
    })
    this.scene.onDisposeObservable.addOnce(() => restoreParticles.remove())
    const fog = Color3.FromHexString(art.theme.fog)
    this.scene.clearColor = new Color4(fog.r, fog.g, fog.b, 1)
    this.scene.fogColor = fog
    this.scene.fogMode = Scene.FOGMODE_EXP2
    this.scene.fogDensity = .0037
    this.camera = new FreeCamera('rider-camera', this.camFrom.clone(), this.scene)
    this.camera.minZ = .09
    this.camera.maxZ = 650
    this.camera.inputs.clear()
    const ambient = new HemisphericLight('sky bounce', new Vector3(.2, 1, .3), this.scene)
    ambient.diffuse = new Color3(.68, .83, 1)
    ambient.groundColor = new Color3(.19, .3, .46)
    ambient.intensity = .85
    this.sun = new DirectionalLight('key', new Vector3(-.37, -.85, .48), this.scene)
    this.sun.position.set(55, 90, -36)
    this.sun.diffuse = new Color3(.88, .95, 1)
    this.sun.intensity = 1.15
    this.apply(graphics)
  }
  static async create(canvas: HTMLCanvasElement, art: Art, graphics: Graphics, measureGpu: boolean) {
    let engine: AbstractEngine | undefined
    if (graphics.backend === 'webgpu' && window.isSecureContext && ('gpu' in navigator)) {
      let candidate: AbstractEngine | undefined
      try {
        const [{ WebGPUEngine }] = await Promise.all([
          import('@babylonjs/core/Engines/webgpuEngine'),
          import('@babylonjs/core/Engines/WebGPU/Extensions/index'),
        ])
        if (await WebGPUEngine.IsSupportedAsync) {
          const next = new WebGPUEngine(canvas, { antialias: true, enableAllFeatures: false, powerPreference: 'high-performance',
            deviceDescriptor: measureGpu ? { requiredFeatures: ['timestamp-query'] } : undefined })
          candidate = next
          await next.initAsync()
          engine = next
        }
      } catch (error) {
        console.warn('WebGPU', error)
        if (candidate) {
          try { candidate.dispose() } catch (disposeError) { console.warn('WebGPU cleanup', disposeError) }
          // A canvas that acquired a WebGPU context cannot acquire a WebGL context.
          const replacement = canvas.cloneNode(false) as HTMLCanvasElement
          canvas.replaceWith(replacement)
          canvas = replacement
        }
      }
    }
    if (!engine) {
      const webgl = new Engine(canvas, true, { stencil: true, preserveDrawingBuffer: false, powerPreference: 'high-performance' })
      if (webgl.webGLVersion < 2) { webgl.dispose(); throw new Error('此浏览器需要启用 WebGL 2') }
      engine = webgl
    }
    const view = new View(engine, art, graphics, measureGpu)
    const driverModel = art.driver ? view.loadModel(art.driver).catch(error => { console.warn(error); return undefined }) : undefined
    if (art.bike) {
      try {
        view.bikeModel = await view.loadModel(art.bike)
        const nodes = [...view.bikeModel.transformNodes, ...view.bikeModel.meshes]
        for (const mark of ['front_wheel', 'rear_wheel', 'camera_first', 'trail_origin']) {
          if (!nodes.some(node => node.name === mark)) throw new Error('车模缺少挂点 ' + mark)
        }
        const marker = nodes.find(node => node.name === 'trail_origin')!
        marker.computeWorldMatrix(true)
        const anchor = marker.getAbsolutePosition()
        if (Vector3.Distance(anchor, new Vector3(0, P.trailAnchor.y, P.trailAnchor.z)) > .08) throw new Error('尾流挂点与物理坐标偏差过大')
        view.modelSource = art.bike
      } catch (error) { view.bikeModel?.dispose(); view.bikeModel = undefined; console.warn(error) }
    }
    view.driverModel = await driverModel
    return view
  }
  adapterInfo() {
    const engine = this.engine as AbstractEngine & { getInfo?: () => { vendor: string; renderer: string; version: string } }
    return engine.isWebGPU ? engine.getInfo?.() : (engine as Engine).getGlInfo()
  }
  async loadModel(url: string) {
    const [{ LoadAssetContainerAsync }] = await Promise.all([
      import('@babylonjs/core/Loading/sceneLoader'),
      import('@babylonjs/loaders/glTF/2.0'),
    ])
    return LoadAssetContainerAsync(url, this.scene, { pluginExtension: '.glb' })
  }
  private mat(name: string, color: string, emission = 0, alpha = 1) {
    const key = [name, color, emission, alpha].join(':')
    const previous = this.materials.get(key)
    if (previous) return previous
    const material = new StandardMaterial(name, this.scene)
    const rgb = Color3.FromHexString(color)
    material.diffuseColor = rgb
    material.specularColor = rgb.scale(.5)
    material.emissiveColor = rgb.scale(emission)
    material.alpha = alpha
    material.backFaceCulling = false
    if (emission > .7) material.disableLighting = true
    this.materials.set(key, material)
    return material
  }
  apply(graphics: Graphics) {
    if (graphics.scale !== this.graphics.scale || graphics.dynamic !== this.graphics.dynamic) {
      this.dynamicScale = 1
      this.resolutionTarget = 0
    } else if (graphics.bloom !== this.graphics.bloom || graphics.shadows !== this.graphics.shadows) {
      this.resolutionTarget = 0
    }
    Object.assign(this.graphics, graphics)
    if (graphics.bloom && !this.glow) {
      this.glow = new GlowLayer('emissive bleed', this.scene, { mainTextureRatio: .42, blurKernelSize: 32 })
      this.glow.intensity = .55
      if (this.boundary) this.glow.addExcludedMesh(this.boundary.mesh)
    }
    if (!graphics.bloom && this.glow) { this.glow.dispose(); this.glow = undefined }
    if (graphics.shadows && !this.shadow) {
      this.shadow = new ShadowGenerator(1024, this.sun)
      this.shadow.usePercentageCloserFiltering = true
      this.shadow.bias = .001
      for (const bike of this.bikes.values()) for (const mesh of bike.shadowCasters) this.shadow.addShadowCaster(mesh, false)
    }
    if (!graphics.shadows && this.shadow) { this.shadow.dispose(); this.shadow = undefined }
    this.camera.fov = graphics.fov * Math.PI / 180
    this.resize()
  }
  resize() {
    const level = 1 / Math.max(.45, this.graphics.scale * this.dynamicScale)
    if (level === this.engine.getHardwareScalingLevel()) this.engine.resize()
    else this.engine.setHardwareScalingLevel(level)
  }
  private box(name: string, x: number, y: number, z: number, w: number, h: number, d: number, mat: StandardMaterial, parent?: TransformNode) {
    const box = CreateBox(name, { width: w, height: h, depth: d }, this.scene)
    box.parent = parent ?? null
    box.position.set(x, y, z)
    box.material = mat
    return box
  }
  private batchScenery(meshes: Mesh[]) {
    const byMaterial = new Map<Mesh['material'], Mesh[]>()
    for (const mesh of meshes) {
      let group = byMaterial.get(mesh.material)
      if (!group) byMaterial.set(mesh.material, group = [])
      group.push(mesh)
    }
    return Array.from(byMaterial.values()).flatMap(group => {
      const merged = group.length > 1 ? Mesh.MergeMeshes(group, true, true) : undefined
      const batches = merged ? [merged] : group
      for (const mesh of batches) mesh.freezeWorldMatrix()
      return batches
    })
  }
  private zoneWall(arena: Arena) {
    const material = this.mat('safe zone wall', '#315ec2', 1.1, .8)
    if (!this.boundaryTexture) {
      const texture = new DynamicTexture('zone wall stripes', { width: 128, height: 256 }, this.scene, true)
      const ctx = texture.getContext()
      const fade = ctx.createLinearGradient(0, 0, 0, 256)
      fade.addColorStop(0, '#ffffff00')
      fade.addColorStop(.15, '#ffffff27')
      fade.addColorStop(.78, '#ffffff3c')
      fade.addColorStop(1, '#ffffff64')
      ctx.fillStyle = fade
      ctx.fillRect(0, 0, 128, 256)
      ctx.strokeStyle = '#ffffff32'
      ctx.lineWidth = 2
      for (const x of [14, 48, 96]) {
        ctx.beginPath()
        ctx.moveTo(x, 30)
        ctx.lineTo(x + 15, 256)
        ctx.stroke()
      }
      ctx.fillStyle = '#ffffff40'
      for (const y of [102, 161, 220, 252]) ctx.fillRect(0, y, 128, 2)
      texture.hasAlpha = true
      texture.uScale = 32
      texture.wrapV = Texture.CLAMP_ADDRESSMODE
      texture.update()
      material.diffuseTexture = this.boundaryTexture = texture
      material.useAlphaFromDiffuseTexture = true
    }
    const height = 36
    const mesh = CreateCylinder('safe zone wall', { height, diameter: 2, tessellation: 192, cap: Mesh.NO_CAP }, this.scene)
    mesh.material = material
    mesh.position.set(arena.center.x, height / 2, arena.center.z)
    mesh.isPickable = false
    mesh.setEnabled(false)
    return mesh
  }
  private zoneLine(arena: Arena) {
    const count = 192
    const indices: number[] = []
    const normals = new Float32Array((count + 1) * 6)
    for (let i = 0; i <= count; i++) {
      const p = i * 2
      normals[i * 6 + 1] = normals[i * 6 + 4] = 1
      if (i < count) indices.push(p, p + 1, p + 2, p + 1, p + 3, p + 2)
    }
    const mesh = new Mesh('zone line', this.scene)
    const positions = new Float32Array(normals.length)
    const vertices = new VertexData()
    vertices.positions = positions
    vertices.normals = normals
    vertices.indices = indices
    vertices.applyToMesh(mesh, true)
    mesh.material = this.mat('zone line', '#9bc4ff', .92)
    mesh.position.set(arena.center.x, .076, arena.center.z)
    mesh.isPickable = false
    mesh.setEnabled(false)
    this.glow?.addExcludedMesh(mesh)
    return { mesh, positions }
  }
  private updateZoneLine(radius: number) {
    if (!this.boundary || radius === this.boundaryRadius) return
    this.boundaryRadius = radius
    const { mesh, positions } = this.boundary
    const count = positions.length / 6 - 1
    const inner = Math.max(0, radius - .11)
    const outer = radius + .11
    for (let i = 0; i <= count; i++) {
      const angle = i / count * 2 * Math.PI
      const x = Math.cos(angle), z = Math.sin(angle)
      positions[i * 6] = x * inner
      positions[i * 6 + 2] = z * inner
      positions[i * 6 + 3] = x * outer
      positions[i * 6 + 5] = z * outer
    }
    mesh.updateVerticesData('position', positions, true)
  }
  private portScenery(half: number, steel: StandardMaterial, cargo: StandardMaterial, markers: StandardMaterial) {
    const scenery: Mesh[] = []
    for (const side of [-1, 1]) for (const alongX of [true, false]) {
      const edge = half + 19
      const piece = (name: string, along: number, y: number, depth: number, w: number, h: number, d: number,
        material: StandardMaterial) => scenery.push(alongX
        ? this.box(name, along, y, side * (edge + depth), w, h, d, material)
        : this.box(name, side * (edge + depth), y, along, d, h, w, material))

      piece('cargo pier', 0, -4.8, 10, half * 1.72, 2.7, 30, steel)
      for (const x of [-half * .49, half * .44]) {
        for (const post of [x - 10, x + 10]) {
          piece('gantry leg', post, 8, 9, 2.3, 23, 4, steel)
          piece('gantry upright marker', post, 10.7, 6.96, .35, 14, .13, markers)
        }
        piece('gantry bridge', x, 20.1, 9, 27, 2.8, 5.6, steel)
        piece('gantry boom', x + 2, 21.5, 1, 2.6, 1.7, 26, steel)
        piece('gantry crossbar light', x, 19.3, 6.13, 23, .28, .12, markers)
        piece('gantry hoist', x + 2, 18.7, -7, 3.1, 2, 2.6, cargo)
        piece('gantry cable', x + 2, 14.1, -7, .12, 8, .12, cargo)
        piece('gantry spreader', x + 2, 9.9, -7, 6.6, .5, 1.8, steel)
      }

      for (let bay = -3; bay <= 3; bay++) {
        const x = bay * half * .205
        piece('freight container', x, -1.5, -2, 12, 3.4, 4.6, cargo)
        piece('freight door rail', x, -.08, -4.35, 10.8, .16, .12, steel)
        for (const rib of [-4, -2, 0, 2, 4]) piece('freight rib', x + rib, -1.5, -4.35, .16, 2.65, .12, steel)
        if (bay % 2 === 0) piece('stacked freight container', x + 1.1, 1.9, -1, 12, 3.4, 4.6, steel)
      }
    }
    return scenery
  }
  private rampMarkings(ramp: Ramp, material: StandardMaterial) {
    const positions: number[] = [], indices: number[] = [], normals: number[] = []
    const quad = (corners: readonly (readonly [number, number])[]) => {
      const first = positions.length / 3
      for (const [x, t] of corners) {
        positions.push(ramp.x + x * ramp.w, ramp.h * t + .025, ramp.z + (t - .5) * ramp.d * ramp.direction)
      }
      indices.push(first, first + 1, first + 2, first, first + 2, first + 3)
    }
    for (const t of [.24, .50, .76]) {
      const tip = t + .11, gap = .032
      quad([[-.24, t], [0, tip], [0, tip - gap], [-.24, t - gap]])
      quad([[0, tip], [.24, t], [.24, t - gap], [0, tip - gap]])
    }
    quad([[-.35, .925], [.35, .925], [.35, .951], [-.35, .951]])
    VertexData.ComputeNormals(positions, indices, normals)
    const paint = new Mesh('uphill chevrons', this.scene)
    const data = new VertexData()
    Object.assign(data, { positions, indices, normals, uvs: new Array(positions.length / 3 * 2).fill(0) })
    data.applyToMesh(paint)
    paint.material = material
    paint.isPickable = false
    return paint
  }
  arenaScene(arena: Arena) {
    this.resolutionTarget = 0
    const revision = ++this.levelRevision
    this.arena = arena
    this.arenaModelSource = 'builtin'
    this.arenaModel?.dispose()
    this.arenaModel = undefined
    if (this.boundary) this.glow?.removeExcludedMesh(this.boundary.mesh)
    for (const mesh of this.level) mesh.dispose()
    this.level = []
    this.clearRace()
    const isPort = arena.id === 'relay'
    const mat = this.mat('deck ' + arena.id, this.art.theme.floor)
    if (!mat.diffuseTexture) {
      const texture = new DynamicTexture('deck grid', 512, this.scene, true)
      const ctx = texture.getContext()
      ctx.fillStyle = this.art.theme.floor
      ctx.fillRect(0, 0, 512, 512)
      for (let y = 0; y < 512; y += 64) for (let x = 0; x < 512; x += 64) {
        ctx.fillStyle = (x / 64 + y / 64) % 2 ? '#7794ad0a' : '#02060e1a'
        ctx.fillRect(x, y, 64, 64)
        ctx.fillStyle = '#90aabb23'
        ctx.fillRect(x + 6, y + 6, 9, 2)
        ctx.fillRect(x + 6, y + 6, 2, 9)
      }
      ctx.strokeStyle = isPort ? '#66849438' : '#548ba940'
      ctx.lineWidth = 1.5
      for (let i = 64; i < 512; i += 64) {
        ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 512); ctx.moveTo(0, i); ctx.lineTo(512, i); ctx.stroke()
      }
      ctx.strokeStyle = isPort ? '#ba98704a' : '#6dabc759'
      ctx.lineWidth = 3
      ctx.strokeRect(1.5, 1.5, 509, 509)
      texture.uScale = texture.vScale = 6
      texture.anisotropicFilteringLevel = 8
      texture.update()
      mat.diffuseColor = Color3.White()
      mat.diffuseTexture = texture
    }
    const half = arena.half
    const deck = CreateGround('track', { width: half * 2, height: half * 2 }, this.scene)
    deck.material = mat
    deck.receiveShadows = true
    this.level.push(deck)
    const foundation = this.mat('foundation', '#0c1929', .25)
    const rail = this.mat('parapet', this.art.theme.rail)
    const trim = this.mat('lane lights', this.art.theme.trim, .83)
    const lit = this.mat('marker', '#2cb4dd', .92)
    const service = this.mat('deck guidance', isPort ? '#96734f' : '#527687', .38)
    const rampPaint = this.mat('ramp paint', isPort ? '#bc9a73' : '#71a4b9', .18)
    rampPaint.disableLighting = true
    const deadLight = this.mat('skyline light', '#266681', .67)
    const pad = this.mat('industrial', isPort ? '#36414b' : '#253c51')
    this.level.push(this.box('platform', 0, -1.85, 0, half * 2.04, 3.6, half * 2.04, foundation))
    const scenery = isPort ? this.portScenery(half, foundation, rail, service) : []
    const collisionScenery: Mesh[] = []
    const joints = this.mat('deck joints', isPort ? '#30434b' : '#2d4c59', .06)
    for (let i = -7; i <= 7; i++) {
      const offset = i * half / 8
      scenery.push(this.box('deck joint', offset, .011, 0, .09, .018, half * 1.99, joints))
      scenery.push(this.box('deck joint', 0, .011, offset, half * 1.99, .018, .09, joints))
    }
    const step = half / 18
    for (let i = -18; i <= 18; i += 3) {
      for (const side of [-1, 1]) {
        scenery.push(this.box('sector stripe', i * step, .019, side * (half * .47), step * .48, .027, .16, service))
        scenery.push(this.box('sector stripe', side * (half * .47), .019, i * step, .16, .027, step * .48, service))
      }
    }
    for (const side of [-1, 1]) {
      scenery.push(this.box('barrier', half * side, .57, 0, 1.1, 1.2, half * 2, rail))
      scenery.push(this.box('barrier', 0, .57, half * side, half * 2, 1.2, 1.1, rail))
      scenery.push(this.box('track outline', half * side, 1.2, 0, .24, .1, half * 2, trim))
      scenery.push(this.box('track outline', 0, 1.2, half * side, half * 2, .1, .24, trim))
      scenery.push(this.box('inner edge', (half - 3) * side, .012, 0, .11, .023, half * 1.94, trim))
      scenery.push(this.box('inner edge', 0, .012, (half - 3) * side, half * 1.94, .023, .11, trim))
      for (let i = -6; i <= 6; i++) {
        if (i % 2) continue
        if (!isPort) {
          const h = 11 + ((i + 6) * 17 % 35)
          const distant = side * (half + 46 + (i % 3) * 7)
          scenery.push(this.box('pylon', i * 21 + side * 8, h / 2 - 6, distant, 8, h, 12, foundation))
          scenery.push(this.box('pylon', side * (half + 62), h / 2 - 7, i * 25, 10, h, 8, foundation))
          for (let story = 4; story < h - 3; story += 3.6) {
            scenery.push(this.box('pylon level light', i * 21 + side * 8, story - 6, distant - side * 6.04, 5.7, .13, .1, deadLight))
            scenery.push(this.box('pylon level light', side * (half + 56.96), story - 7, i * 25, .1, .13, 5.8, deadLight))
          }
        }
        scenery.push(this.box('wayfinding', i * half / 7, .04, side * (half - 6), 3.5, .07, .23, lit))
        scenery.push(this.box('wayfinding', side * (half - 6), .04, i * half / 7, .23, .07, 3.5, lit))
      }
    }
    for (const o of arena.obstacles) {
      collisionScenery.push(this.box('island', o.x, o.h / 2, o.z, o.w, o.h, o.d, pad))
      collisionScenery.push(this.box('island lights', o.x, o.h + .04, o.z, o.w + .16, .13, o.d + .16, trim))
      collisionScenery.push(this.box('island cap', o.x, o.h + .09, o.z, o.w - .33, .09, o.d - .33, rail))
    }
    for (const ramp of arena.ramps) {
      const shape = new Mesh('launch ramp', this.scene)
      const l = ramp.x - ramp.w / 2, r = ramp.x + ramp.w / 2
      const front = ramp.z - ramp.d / 2 * ramp.direction, rear = ramp.z + ramp.d / 2 * ramp.direction
      const positions = [l, 0, front, r, 0, front, l, ramp.h, rear, r, ramp.h, rear, l, 0, rear, r, 0, rear]
      const indices = [0, 2, 1, 1, 2, 3, 0, 4, 2, 1, 3, 5, 4, 5, 2, 2, 5, 3]
      const normals: number[] = []
      VertexData.ComputeNormals(positions, indices, normals)
      const data = new VertexData(); data.positions = positions; data.indices = indices; data.normals = normals
      data.uvs = [0, 0, 1, 0, 0, 1, 1, 1, 0, 1, 1, 1]
      data.applyToMesh(shape)
      shape.material = pad
      collisionScenery.push(shape, this.rampMarkings(ramp, rampPaint))
      for (const x of [l + .18, r - .18]) {
        const strip = this.box('ramp tracing', x, ramp.h / 2 + .09, ramp.z, .34, .1, Math.hypot(ramp.h, ramp.d), lit)
        strip.rotation.x = -Math.atan2(ramp.h * ramp.direction, ramp.d)
        collisionScenery.push(strip)
      }
    }
    const collisionBatches = this.batchScenery(collisionScenery)
    this.level.push(...collisionBatches, ...this.batchScenery(scenery))
    this.boundary = this.zoneLine(arena)
    this.boundaryRadius = -1
    this.boundaryWall = this.zoneWall(arena)
    this.level.push(this.boundary.mesh, this.boundaryWall)
    const url = this.art.arenas[arena.visual]
    if (url) void this.loadModel(url).then(container => {
      if (this.levelRevision !== revision) { container.dispose(); return }
      container.addAllToScene()
      this.arenaModel = container
      this.arenaModelSource = url
      const nodes = [...container.meshes, ...container.transformNodes]
      if (nodes.some(node => node.name === 'arena_deck')) deck.setEnabled(false)
      if (nodes.some(node => node.name === 'arena_collision_visuals')) {
        for (const feature of collisionBatches) feature.setEnabled(false)
      }
    }).catch(console.warn)
  }
  clearRace() {
    for (const bike of this.bikes.values()) {
      bike.root.dispose()
      bike.runningLights?.dispose()
      bike.brakeLight?.dispose()
    }
    this.tails.clear()
    for (const fx of this.effects) this.releaseFx(fx)
    this.effects = []
    this.bikes.clear()
    for (const ball of this.skillBalls.values()) ball.root.dispose()
    this.skillBalls.clear()
    this.lastTarget = undefined
  }
  showSkillBalls(balls: readonly SkillBall[], now: number) {
    for (const [id, visual] of this.skillBalls) visual.root.setEnabled(balls.some(ball => ball.id === id))
    for (const ball of balls) {
      let visual = this.skillBalls.get(ball.id)
      if (!visual) {
        const spawn = this.arena?.pickupSpawns?.find(item => item.id === ball.id)
        if (!spawn) continue
        const { x, y, z } = spawn.position
        const root = new TransformNode(ball.id, this.scene)
        root.position.set(x, y, z)
        const shell = CreateSphere('skill field', { diameter: 1.85, segments: 12 }, this.scene)
        const core = CreateSphere('skill core', { diameter: .84, segments: 6 }, this.scene)
        const ring = CreateTorus('skill orbit', { diameter: 2.3, thickness: .085, tessellation: 24 }, this.scene)
        const mark = new TransformNode('skill chevrons', this.scene)
        mark.parent = root
        const bars = [-.35, .35].flatMap(y => [-1, 1].map(side => {
          const bar = CreateBox('skill chevron', { width: .64, height: .13, depth: .12 }, this.scene)
          bar.parent = mark
          bar.position.set(.22 * side, y, 0)
          bar.rotation.z = -side * .72
          bar.isPickable = false
          return bar
        }))
        for (const part of [shell, core, ring]) { part.parent = root; part.isPickable = false }
        visual = { root, shell, core, ring, mark, bars, y }
        this.skillBalls.set(ball.id, visual)
      }
      if (visual.skill !== ball.skill) {
        const color = SKILL_BALL.types[ball.skill].color
        visual.shell.material = this.mat('skill field', color, .83, .26)
        visual.core.material = this.mat('skill core', color, .88)
        visual.ring.material = this.mat('skill orbit', color, 1.35)
        const highlight = this.mat('skill glyph', '#fcfaff', 1.4)
        for (const bar of visual.bars) bar.material = highlight
        visual.skill = ball.skill
      }
      const spin = now * .0016 + visual.root.position.z
      visual.root.position.y = visual.y + Math.sin(spin * 1.2) * .13
      visual.ring.rotation.set(.5 + Math.sin(spin) * .28, spin, .35)
      visual.core.rotation.y = spin
      const facing = Math.atan2(this.camera.position.x - visual.root.position.x, this.camera.position.z - visual.root.position.z)
      visual.mark.rotation.set(0, facing, ball.skill === 'jump' ? 0 : -Math.PI / 2)
      visual.mark.position.set(Math.sin(facing) * .86, 0, Math.cos(facing) * .86)
    }
  }
  private getBike(id: string, team: number): Bike {
    const existing = this.bikes.get(id)
    if (existing) return existing
    const root = new TransformNode(id, this.scene)
    const body = new TransformNode(id + '-chassis', this.scene)
    body.parent = root
    const color = COLORS[team % COLORS.length]
    const hull = this.mat('carbon', '#182936')
    const fairing = this.mat('brushed panels', '#436073')
    const tire = this.mat('tires', '#10151c')
    const neon = this.mat('team light', color, .95)
    const white = this.mat('headlight', '#caf7ff', 1.2)
    const meshes: Mesh[] = []
    const wheels: TransformNode[] = []
    let cockpit = new Vector3(0, .69, .34)
    let grips: Bike['grips']
    const steeringPivot = (position: Vector3) => {
      const node = new TransformNode(id + '-steering', this.scene)
      node.parent = body
      node.position.copyFrom(position)
      return node
    }
    let steering: TransformNode | undefined
    if (this.bikeModel) {
      const model = this.bikeModel.instantiateModelsToScene(name => name, false, { doNotInstantiate: true })
      for (const node of model.rootNodes) node.parent = body
      for (const node of model.rootNodes) for (const mesh of node.getChildMeshes()) if (mesh instanceof Mesh) meshes.push(mesh)
      for (const mesh of meshes) {
        if (mesh.name.match(/glow|accent/i)) mesh.material = neon
      }
      const descendants = body.getDescendants()
      const marker = descendants.find(node => node.name === 'camera_first')
      if (marker instanceof TransformNode) { marker.computeWorldMatrix(true); cockpit = marker.getAbsolutePosition().clone() }
      const mount = descendants.find(node => node.name === 'steering_pivot')
      const inverse = body.computeWorldMatrix(true).clone().invert()
      const inBody = (node: TransformNode) => {
        node.computeWorldMatrix(true)
        return Vector3.TransformCoordinates(node.getAbsolutePosition(), inverse)
      }
      const left = descendants.find(node => node.name === 'grip_left')
      const right = descendants.find(node => node.name === 'grip_right')
      if (left instanceof TransformNode && right instanceof TransformNode) {
        grips = { left: inBody(left), right: inBody(right) }
      }
      if (mount instanceof TransformNode) {
        steering = steeringPivot(inBody(mount))
        mount.setParent(steering)
      }
      for (const node of descendants) {
        if (node instanceof TransformNode && ['front_wheel', 'rear_wheel'].includes(node.name)) {
          node.rotationQuaternion ??= Quaternion.Identity()
          const pivot = node.parent
          const trim = pivot?.getChildren().filter(piece => piece !== node && piece.name.startsWith(node.name + ' ')) ?? []
          for (const part of trim) if (part instanceof TransformNode) part.setParent(node)
          wheels.push(node)
        }
      }
    } else {
      const make = (name: string, x: number, y: number, z: number, w: number, h: number, d: number, material: StandardMaterial) => {
        const mesh = this.box(name, x, y, z, w, h, d, material, body)
        meshes.push(mesh)
        return mesh
      }
      const spine = make('central chassis', 0, .03, -.1, .5, .43, 1.47, hull)
      spine.rotation.x = -.08
      make('saddle', 0, .33, -.43, .47, .12, .88, hull)
      make('power cell', 0, .02, .17, .58, .37, .7, fairing)
      const nose = make('split nose', 0, .24, .65, .49, .25, .69, fairing)
      nose.rotation.x = .23
      make('headlamp', 0, .24, .998, .37, .045, .066, white)
      make('brake lens', 0, .124, -1.02, .34, .1, .13, white)
      steering = steeringPivot(new Vector3(0, .49, .56))
      make('bar', 0, .49, .56, .83, .047, .09, hull).setParent(steering)
      grips = { left: new Vector3(-.37, .538, .56), right: new Vector3(.37, .538, .56) }
      for (const side of [-1, 1]) {
        make('light rail', side * .275, .11, -.05, .045, .092, 1.43, neon)
        const fork = make('fork', side * .145, .02, .835, .1, .61, .1, fairing)
        fork.rotation.x = -.28
        make('grip', side * .37, .49, .56, .17, .07, .1, hull).setParent(steering)
        for (const z of [-.87, .86]) {
          const rim = CreateTorus('induction rim', { diameter: .61, thickness: .046, tessellation: 22 }, this.scene)
          rim.parent = body
          rim.rotation.z = Math.PI / 2
          rim.position.set(side * .155, -.08, z)
          rim.material = neon
          meshes.push(rim)
        }
      }
      for (const z of [-.87, .86]) {
        const wheel = CreateCylinder('wheel', { diameter: .85, height: .295, tessellation: 22 }, this.scene)
        wheel.rotation.z = Math.PI / 2
        wheel.parent = body
        wheel.position.set(0, -.08, z)
        wheel.material = tire
        meshes.push(wheel)
      }
    }
    const driver = this.makeDriver(body, grips, neon, meshes)
    const rearLenses = meshes.filter(mesh => /brake lens/i.test(mesh.name))
    const brakeLight = rearLenses.length ? this.mat('brake lens', '#681a25', 1).clone(id + '-brake light') : undefined
    for (const lens of rearLenses) lens.material = brakeLight!
    const lights = meshes.filter(mesh => mesh.material === neon)
    const shadowCasters = meshes.filter(mesh => mesh.material !== neon && mesh.material !== brakeLight)
    for (const mesh of shadowCasters) this.shadow?.addShadowCaster(mesh, false)
    const runningLights = lights.length ? neon.clone(id + '-running lights') : undefined
    for (const light of lights) light.material = runningLights!
    const bike: Bike = { root, body, wheels, yaw: 0, grounded: true, suspension: 0, cockpit, grips, steering, color, shadowCasters, driver,
      runningLights, lightColor: neon.emissiveColor, brakeLight, brakeGlow: 0 }
    this.bikes.set(id, bike)
    return bike
  }
  private makeDriver(body: TransformNode, grips: Bike['grips'], neon: StandardMaterial, meshes: Mesh[]): BikeDriver | undefined {
    if (!this.driverModel) return
    const root = new TransformNode('mounted driver', this.scene)
    root.parent = body
    const driver = this.driverModel.instantiateModelsToScene(name => name, false, { doNotInstantiate: true })
    for (const node of driver.rootNodes) node.parent = root
    for (const mesh of root.getChildMeshes()) {
      if (!(mesh instanceof Mesh)) continue
      if (/accent|glow/i.test(mesh.name)) mesh.material = neon
      meshes.push(mesh)
    }
    const arms: BikeDriver['arms'] = []
    const descendants = root.getDescendants()
    const detailedModel = descendants.find(node => node.name === 'driver_full')
    const distantModel = descendants.find(node => node.name === 'driver_low')
    let detail = root
    let low: TransformNode | undefined
    if (detailedModel instanceof TransformNode && distantModel instanceof TransformNode) {
      detail = new TransformNode('detailed rider', this.scene)
      detail.parent = root
      detailedModel.setParent(detail)
      low = distantModel
      low.setEnabled(false)
    }
    for (const hand of ['left', 'right'] as const) {
      const forearm = descendants.find(node => node.name === 'rider_forearm_' + hand)
      const grip = grips?.[hand]
      if (!(forearm instanceof TransformNode) || !grip) continue
      const pivot = new TransformNode('driver elbow ' + hand, this.scene)
      pivot.parent = detail
      forearm.computeWorldMatrix(true)
      pivot.position.copyFrom(forearm.getAbsolutePosition())
      pivot.rotationQuaternion = Quaternion.Identity()
      forearm.setParent(pivot)
      arms.push({ pivot, grip, direction: Vector3.Zero() })
    }
    return { root, detail, low, distant: false, arms }
  }
  private selectDriverDetail(driver: BikeDriver, x: number, y: number, z: number) {
    if (!driver.low) return
    const eye = this.camera.position
    const distanceSquared = (x - eye.x) ** 2 + (y - eye.y) ** 2 + (z - eye.z) ** 2
    const distant = distanceSquared > (driver.distant ? 36 : 44) ** 2
    if (distant === driver.distant) return
    driver.distant = distant
    driver.detail.setEnabled(!distant)
    driver.low.setEnabled(distant)
  }
  private poseDriver(bike: Bike) {
    if (!bike.driver) return
    const yaw = bike.steering?.rotation.y ?? 0
    const s = Math.sin(yaw), c = Math.cos(yaw)
    const x0 = bike.steering?.position.x ?? 0, z0 = bike.steering?.position.z ?? 0
    for (const { pivot, grip, direction } of bike.driver.arms) {
      const x = grip.x - x0, z = grip.z - z0
      direction.set(x0 + x * c + z * s - pivot.position.x, grip.y - pivot.position.y,
        z0 - x * s + z * c - pivot.position.z)
      const length = direction.length()
      if (length < .001) continue
      pivot.scaling.z = length
      direction.scaleInPlace(1 / length)
      Quaternion.FromUnitVectorsToRef(Vector3.LeftHandedForwardReadOnly, direction, pivot.rotationQuaternion!)
    }
  }
  trailUpdate(trails: Trail[], removedThrough: number, full: boolean, removedOwners?: Record<string, number>) {
    this.tails.update(trails, removedThrough, full, removedOwners)
  }
  explode(event: Elimination, local: boolean) {
    const origin = new Vector3(event.position.x, event.position.y, event.position.z)
    const config = this.art.explosion
    const mat = this.mat('hot sparks', config.color ?? COLORS[(event.color ?? event.team) % COLORS.length], 1.1)
    const ring = CreateTorus('shock front', { diameter: 1, thickness: .022, tessellation: 42 }, this.scene)
    ring.position.copyFrom(origin)
    ring.material = mat
    const lamp = CreateBox('flash', { size: .8 }, this.scene)
    lamp.material = this.mat('flash', '#ffdaab', 1.4)
    lamp.position.copyFrom(origin)
    const sparks = this.graphics.particles ? config.sparks : Math.min(6, config.sparks)
    const bits = sparks > 0 ? this.particles(
      this.box('spark cloud', origin.x, origin.y, origin.z, .07, .08, .37, mat),
      Array.from({ length: sparks }, (_, index) => {
        const phase = index * 2.399
        const speed = config.speed * (.5 + (index % 9) / 13)
        return new Vector3(Math.sin(phase) * speed, (4 + index % 7) * config.speed / 13, Math.cos(phase) * speed)
      }), true) : undefined
    const smokeMaterial = this.mat('smoke', config.smokeColor, .04, .32)
    let smoke: FxParticles | undefined
    if (this.graphics.particles && config.smoke > 0) {
      const mesh = CreateSphere('ion smoke', { diameter: 1.15, segments: 4 }, this.scene)
      mesh.position.copyFrom(origin)
      mesh.material = smokeMaterial
      smoke = this.particles(mesh, Array.from({ length: config.smoke }, (_, index) => {
        const phase = index * 2.399
        const speed = 1 + index % 4
        return new Vector3(Math.sin(phase) * speed, 1 + index % 3, Math.cos(phase) * speed)
      }))
    }
    this.effects.push({ age: 0, bits, smoke, ring, lamp })
    if (local) this.shake = config.shake
  }
  private particles(mesh: Mesh, velocities: Vector3[], rotate = false): FxParticles {
    const transforms = new Float32Array(velocities.length * 16)
    const matrix = Matrix.Identity()
    for (let i = 0; i < velocities.length; i++) {
      if (rotate) Matrix.RotationYToRef(i * 2.399, matrix)
      matrix.copyToArray(transforms, i * 16)
    }
    mesh.isPickable = false
    mesh.alwaysSelectAsActiveMesh = true
    mesh.doNotSyncBoundingInfo = true
    mesh.thinInstanceSetBuffer('matrix', transforms, 16, false)
    return { mesh, transforms, velocities }
  }
  private moveParticles(group: FxParticles, age: number, fade: number, drop: number, scale?: number) {
    const { mesh, transforms, velocities } = group
    for (let i = 0; i < velocities.length; i++) {
      const { x, y, z } = velocities[i]
      const offset = i * 16
      transforms[offset + 12] = x * age
      transforms[offset + 13] = y * age - drop
      transforms[offset + 14] = z * age
      if (scale !== undefined) transforms[offset] = transforms[offset + 5] = transforms[offset + 10] = scale
    }
    mesh.visibility = fade
    mesh.thinInstanceBufferUpdated('matrix')
  }
  private releaseFx(fx: Fx) {
    fx.bits?.mesh.dispose()
    fx.smoke?.mesh.dispose()
    fx.ring.dispose()
    fx.lamp.dispose()
  }
  private animateFx(dt: number) {
    const config = this.art.explosion
    this.effects = this.effects.filter(effect => {
      effect.age += dt
      const t = effect.age / config.duration
      if (t >= 1) { this.releaseFx(effect); return false }
      effect.ring.scaling.setAll(.3 + Math.sqrt(t) * config.ringSize)
      effect.ring.visibility = 1 - t
      const flash = Math.max(0, (1 - t * 3) * config.flash * 3)
      effect.lamp.setEnabled(flash > 0)
      effect.lamp.scaling.setAll(flash)
      if (effect.bits) this.moveParticles(effect.bits, effect.age, 1 - t, effect.age * effect.age * 7)
      if (effect.smoke) this.moveParticles(effect.smoke, effect.age, (1 - t) ** 2, 0, .65 + t * 3.1)
      return true
    })
  }
  private renderScene() {
    this.engine.beginFrame()
    try {
      this.scene.render()
    } finally {
      this.engine.endFrame()
    }
  }
  private cockpitHands(bike: Bike) {
    const root = new TransformNode('cockpit rider', this.scene)
    root.parent = bike.body
    const fabric = this.mat('race suit fabric', '#27313b')
    const leather = this.mat('racing glove leather', '#151b22')
    const padding = this.mat('glove knuckle and cuff', '#414a56')
    fabric.specularPower = 12
    fabric.specularColor.set(.022, .024, .029)
    padding.specularPower = 22
    padding.specularColor.set(.039, .043, .050)
    const light = this.mat('racing suit light piping', bike.color, .81)
    const arms = [-1, 1].map(side => {
      const { x, y, z } = bike.cockpit
      const grip = bike.grips?.[side < 0 ? 'left' : 'right'] ?? new Vector3(x + side * .34, y - .22, z + .27)
      const elbow = new Vector3(x + side * .50, y - .49, z - .56)
      const wristYaw = -side * .16
      const hand = new TransformNode(side < 0 ? 'left glove' : 'right glove', this.scene)
      hand.parent = root
      const sleeve = new TransformNode(side < 0 ? 'left race sleeve' : 'right race sleeve', this.scene)
      sleeve.parent = root
      sleeve.rotationQuaternion = Quaternion.Identity()
      const oval = (name: string, mat: StandardMaterial, px: number, py: number, pz: number,
        w: number, h: number, d: number, pitch = 0, yaw = 0) => {
        const mesh = CreateSphere(name, { diameter: 1, segments: 8 }, this.scene)
        mesh.material = mat
        mesh.position.set(px, py, pz)
        mesh.scaling.set(w, h, d)
        mesh.rotation.set(pitch, yaw, 0)
        return mesh
      }
      const fingers = Array.from({ length: 4 }, (_, i) => {
        const across = (i - 1.5) * .021 * side
        const reach = [.054, .062, .058, .048][i]
        return [
          oval('glove finger', leather, across, -.005, reach - .017, .024, .031, .060, .37),
          oval('curled fingertip', leather, across, -.044, reach + .012, .023, .071, .029, -.24),
        ]
      }).flat()
      const palm = oval('glove palm', leather, 0, .003, -.013, .101, .057, .125)
      const thumb = oval('glove thumb', leather, -side * .049, -.025, -.003, .038, .044, .080, .32, -side * .33)
      const patches = Array.from({ length: 4 }, (_, i) => oval('knuckle padding', padding,
        (i - 1.5) * .022, .024, .027, .023, .017, .037))
      Mesh.MergeMeshes([palm, thumb, ...fingers], true)!.parent = hand
      Mesh.MergeMeshes(patches, true)!.parent = hand
      oval('glove light', light, -side * .023, .030, -.010, .014, .006, .050, 0, side * .19).parent = hand

      // A tapered fabric sleeve from elbow to wrist. The cuff and piping share its profile.
      const profile = [[0, .082, .065], [.21, .083, .067], [.45, .071, .058],
        [.70, .055, .048], [.86, .043, .037], [.96, .041, .035], [1, .041, .034]]
      const skin = (name: string, mat: StandardMaterial, rows: number[][], columns: number,
        angle: (t: number, phase: number) => number, offset: number) => {
        const positions: number[] = [], indices: number[] = [], normals: number[] = []
        for (const [t, w, h] of rows) for (let j = 0; j <= columns; j++) {
          const a = angle(t, j / columns)
          positions.push(Math.cos(a) * (w + offset), Math.sin(a) * (h + offset) - .023 * Math.sin(t * Math.PI), t)
        }
        const stride = columns + 1
        for (let row = 0; row < rows.length - 1; row++) for (let j = 0; j < columns; j++) {
          const a = row * stride + j
          indices.push(a, a + stride, a + 1, a + 1, a + stride, a + stride + 1)
        }
        VertexData.ComputeNormals(positions, indices, normals)
        const mesh = new Mesh(name, this.scene)
        const data = new VertexData()
        Object.assign(data, { positions, indices, normals })
        data.applyToMesh(mesh)
        mesh.material = mat
        mesh.parent = sleeve
      }
      const circle = (_t: number, phase: number) => 2 * Math.PI * phase
      skin('tailored race sleeve', fabric, profile, 16, circle, 0)
      skin('reinforced wrist cuff', padding, profile.slice(-3), 16, circle, .003)
      const piping = (offset: number) => (t: number, phase: number) =>
        Math.PI / 2 + side * (.52 - .46 * t + offset) + (phase - .5) * .135
      skin('sleeve light piping', light, profile.slice(0, -1), 2, piping(.04), .003)
      skin('sleeve light inset', light, profile.slice(2, -2), 2, piping(.38), .003)
      return { hand, sleeve, grip, elbow, wristYaw, wrist: new Vector3() }
    })
    return { root, arms }
  }
  private poseCockpit(bike: Bike) {
    if (!bike.hands) return
    const pivot = bike.steering?.position
    const yaw = bike.steering?.rotation.y ?? 0
    const s = Math.sin(yaw), c = Math.cos(yaw)
    for (const arm of bike.hands.arms) {
      const { hand, grip, sleeve, wrist, elbow } = arm
      if (pivot) {
        const x = grip.x - pivot.x, z = grip.z - pivot.z
        hand.position.set(pivot.x + x * c + z * s, grip.y, pivot.z - x * s + z * c)
      } else hand.position.copyFrom(grip)
      hand.rotation.y = yaw + arm.wristYaw
      // Keep the cuff attached to the back of the glove as each grip moves.
      wrist.set(hand.position.x - Math.sin(hand.rotation.y) * .058, hand.position.y - .012,
        hand.position.z - Math.cos(hand.rotation.y) * .058).subtractInPlace(elbow)
      sleeve.position.copyFrom(elbow)
      sleeve.scaling.z = wrist.length()
      wrist.scaleInPlace(1 / sleeve.scaling.z)
      Quaternion.FromUnitVectorsToRef(Vector3.LeftHandedForwardReadOnly, wrist, sleeve.rotationQuaternion!)
    }
  }
  private exhaust(bike: Bike, backfire: number) {
    if (!bike.flames && backfire > 0) {
      bike.flames = [-1, 1].map(side => {
        const flame = CreateSphere('exhaust flash', { diameter: 1, segments: 8 }, this.scene)
        flame.parent = bike.body
        flame.material = this.mat('hot exhaust', '#ff973d', 1.8)
        flame.rotation.y = -side * .16
        return flame
      })
    }
    const heat = clamp(backfire / POWERTRAIN.backfireTime, 0, 1)
    for (const flame of bike.flames ?? []) {
      flame.setEnabled(heat > 0)
      if (heat > 0) {
        const side = flame.rotation.y < 0 ? 1 : -1
        flame.position.set(side * (.099 + .023 * heat), -.073 - .013 * heat, -.576 - .15 * heat)
        flame.scaling.set(.057 * heat, .048 * heat, .31 * heat)
      }
    }
  }
  race(riders: Rider[], follow: string | undefined, first: boolean, rear: boolean, ring: number, dt: number,
    protectionTick: number, minimumSpeed: number, lookYaw: number, lookPitch: number, localId?: string, localSteer = 0) {
    const target = riders.find(r => r.id === follow)
    for (const r of riders) {
      const bike = this.getBike(r.id, r.color ?? r.team)
      const protectionLeft = r.protectedUntil - protectionTick
      const cockpit = r.alive && r.id === follow && first
      if (cockpit && !bike.hands) bike.hands = this.cockpitHands(bike)
      bike.hands?.root.setEnabled(cockpit && !rear)
      bike.driver?.root.setEnabled(r.alive && !cockpit)
      bike.root.setEnabled(r.alive)
      if (!r.alive) continue
      this.exhaust(bike, r.powertrain?.backfire ?? 0)
      const lightPulse = protectionLeft > 0 ? .82 + .18 * Math.cos(protectionLeft * 5 * Math.PI / TICK_HZ) : 1
      if (bike.runningLights) bike.lightColor.scaleToRef(lightPulse, bike.runningLights.emissiveColor)
      if (bike.brakeLight) {
        const brake = r.powertrain?.brake ?? 0
        bike.brakeGlow += (Math.sqrt(brake) - bike.brakeGlow) * (1 - Math.exp(-27 * dt))
        Color3.LerpToRef(tailLightColor, brakeLightColor, bike.brakeGlow, bike.brakeLight.emissiveColor)
      }
      const delta = Math.atan2(Math.sin(r.yaw - bike.yaw), Math.cos(r.yaw - bike.yaw))
      if (bike.steering) {
        const steer = r.id === localId ? localSteer : clamp(delta / Math.max(dt, .004) / P.turnRate, -1, 1)
        const angle = steer * (.34 - .14 * clamp(r.speed / CAMERA.speedReference, 0, 1))
        bike.steering.rotation.y += (angle - bike.steering.rotation.y) * (1 - Math.exp(-19 * dt))
      }
      if (cockpit && !rear) this.poseCockpit(bike)
      if (!cockpit && bike.driver) {
        this.selectDriverDetail(bike.driver, r.x, r.y, r.z)
        if (!bike.driver.distant) this.poseDriver(bike)
      }
      if (!bike.grounded && r.grounded) bike.suspension = -.21
      bike.grounded = r.grounded
      bike.suspension *= Math.exp(-9 * dt)
      bike.root.position.set(r.x, r.y, r.z)
      bike.root.rotation.y = r.yaw
      bike.body.position.y = bike.suspension
      bike.body.rotation.z += (clamp(-delta * .14 / Math.max(dt, .008), -.55, .55) - bike.body.rotation.z) * (1 - Math.exp(-8 * dt))
      const pitch = clamp(-Math.atan2(r.vy, r.speed || 1), -.45, .42)
      bike.body.rotation.x += (pitch - bike.body.rotation.x) * (1 - Math.exp(-30 * dt))
      const wheelSpin = Quaternion.RotationAxis(Vector3.Right(), r.speed * dt / .43)
      for (const wheel of bike.wheels) wheel.rotationQuaternion?.multiplyInPlace(wheelSpin)
      bike.yaw = r.yaw
    }
    if (this.arena) {
      const visible = ring < this.arena.ring - .08 && ring > 0
      this.boundary?.mesh.setEnabled(visible)
      this.boundaryWall?.setEnabled(visible)
      if (visible) {
        this.updateZoneLine(ring)
        this.boundaryWall?.scaling.set(ring, 1, ring)
        if (this.boundaryTexture) this.boundaryTexture.uOffset = (this.boundaryTexture.uOffset + dt * .22) % 1
      }
    }
    if (target) this.track(target, first, rear, dt, lookYaw, lookPitch)
    const trailStart = performance.now()
    this.tails.drawTips(riders, protectionTick, minimumSpeed)
    const trailUploadBytes = this.tails.flush()
    const trailUploadMs = performance.now() - trailStart
    this.animateFx(dt)
    const sceneStart = performance.now()
    this.renderScene()
    const timing: RenderTiming = { drawCalls: this.instrumentation.drawCallsCounter.current,
      trailUploadMs, trailUploadBytes, sceneSubmitMs: performance.now() - sceneStart }
    const counter = this.gpuCounter
    if (counter && counter.count > this.gpuTimingCount) {
      this.gpuTimingCount = counter.count
      if (Number.isFinite(counter.current) && counter.current > 0) {
        if (this.engine.isWebGPU) timing.gpuPassMs = counter.current / 1e6
        else timing.gpuFrameMs = counter.current / 1e6
      }
    }
    return timing
  }
  private track(r: Rider, first: boolean, rear: boolean, dt: number, lookYaw: number, lookPitch: number) {
    const yaw = r.yaw + (rear ? Math.PI : 0) + (first ? clamp(lookYaw, -1.65, 1.65) : lookYaw)
    const direction = new Vector3(Math.sin(yaw), 0, Math.cos(yaw))
    const point = new Vector3(r.x, r.y, r.z)
    const mode = String(first) + rear
    const bike = this.bikes.get(r.id)!
    const speed = clamp(r.speed / CAMERA.speedReference, 0, 1)
    const distance = 5.9 + speed * 2.3
    const from = first && r.alive ? Vector3.TransformCoordinates(bike.cockpit.add(new Vector3(0, .025, -.24)), bike.body.computeWorldMatrix(true))
      : point.subtract(direction.scale(distance * Math.cos(lookPitch))).add(new Vector3(0, Math.max(.8, 2.45 + speed * .68 - distance * Math.sin(lookPitch)), 0))
    const forward = Math.max(0, Math.cos(lookYaw))
    if (!first && !rear) {
      // Move the camera off the bike's centerline so its own wall does not obscure the rider.
      const offset = (CAMERA.chaseOffset + speed * CAMERA.chaseSpeedOffset) * forward ** 2 * Math.cos(lookPitch)
      from.x += direction.z * offset
      from.z -= direction.x * offset
    }
    const lead = rear ? 1.8 : 1.8 + (4.7 + speed * 4) * forward
    const aim = first && r.alive ? from.add(direction.scale(12)).add(new Vector3(0, 12 * Math.tan(lookPitch - .15), 0))
      : point.add(direction.scale(lead)).add(new Vector3(0, .6, 0))
    if (this.lastTarget !== r.id || mode !== this.lastCameraMode || Vector3.Distance(this.camFrom, from) > 35) {
      this.camFrom.copyFrom(from)
      this.camAt.copyFrom(aim)
    } else if (first && r.alive) {
      // Keep the eye point fixed to the cockpit while easing only the view direction.
      this.camAt.addInPlace(from.subtract(this.camFrom))
      this.camFrom.copyFrom(from)
      Vector3.LerpToRef(this.camAt, aim, 1 - Math.exp(-37 * dt), this.camAt)
    } else {
      const blend = 1 - Math.exp(-15 * dt)
      Vector3.LerpToRef(this.camFrom, from, blend, this.camFrom)
      Vector3.LerpToRef(this.camAt, aim, blend, this.camAt)
    }
    this.lastCameraMode = mode
    this.lastTarget = r.id
    this.camera.position.copyFrom(this.camFrom)
    if (this.graphics.shake && this.shake > .001) {
      this.camera.position.y += Math.sin(performance.now() * .13) * this.shake
      this.shake *= Math.exp(-8 * dt)
    }
    this.camera.fov = (this.graphics.fov + (this.graphics.speedFx ? speed * 7 : 0)) * Math.PI / 180
    this.camera.setTarget(this.camAt)
  }
  menu(dt: number, now: number) {
    const t = now / 1000
    const r: Rider = { id: 'showcase', name: '', team: 0, x: 31, y: .53, z: 12, yaw: -.98, speed: 0,
      vx: 0, vy: 0, vz: 0, alive: true, lives: 1, out: 0, grounded: true, ack: 0, kills: 0, protectedUntil: 0, respawnAt: 0 }
    const bike = this.getBike(r.id, 0)
    this.poseDriver(bike)
    bike.root.position.set(r.x, r.y, r.z)
    bike.root.rotation.y = r.yaw
    bike.body.rotation.z = .21
    if (!this.tails.latest) {
      const make = (x: number, z: number): Point => ({ x, y: .03, z })
      this.trailUpdate([
        { id: 1, owner: 'stage', team: 0, a: make(32.03, 11.35), b: make(38, 17), until: Infinity },
        { id: 2, owner: 'stage', team: 0, a: make(38, 17), b: make(62, 37), until: Infinity },
        { id: 3, owner: 'stage', team: 1, a: make(-32, 22), b: make(35, 47), until: Infinity },
      ], 0, false)
    }
    this.tails.flush()
    this.camera.fov = .79
    const portrait = this.engine.getRenderWidth() < this.engine.getRenderHeight()
    this.camera.position.set(26.7 + Math.sin(t * .16) * .55, 1.72 + Math.sin(t * .21) * .13, 7.85)
    this.camera.setTarget(portrait ? new Vector3(31.5, .22, 13.4) : new Vector3(32.65, .49, 20.3))
    this.boundary?.mesh.setEnabled(false)
    this.boundaryWall?.setEnabled(false)
    this.animateFx(dt)
    this.renderScene()
  }
  measure(dt: number, target: number) {
    if (Math.abs(target - this.resolutionTarget) > .001) {
      if (this.graphics.dynamic && this.resolutionTarget !== 0 && this.resolutionProbe) {
        this.dynamicScale = this.resolutionProbe.scale
        this.resize()
      }
      this.resolutionTarget = target
      this.samples = this.frameSum = 0
      this.resolutionProbe = undefined
      this.rejectedResolutionMean = undefined
    }
    this.frameSum += dt
    this.samples++
    if (this.samples < 55) return
    const mean = this.frameSum / this.samples
    if (this.graphics.dynamic) {
      const former = this.dynamicScale
      const probe = this.resolutionProbe
      if (probe) {
        this.resolutionProbe = undefined
        // Stable browser throttling or a CPU bottleneck can survive a GPU resolution change.
        if (mean > probe.mean * .95) {
          this.dynamicScale = probe.scale
          this.rejectedResolutionMean = probe.mean
        }
      } else if (mean > target * 1.19 && former > .63) {
        const rejected = this.rejectedResolutionMean
        if (rejected === undefined || Math.abs(mean - rejected) > rejected * .12) {
          this.resolutionProbe = { scale: former, mean }
          this.rejectedResolutionMean = undefined
          this.dynamicScale = Math.max(.63, former - .16)
        }
      } else if (mean < target * 1.045) {
        this.dynamicScale = Math.min(1, former + .035)
        this.rejectedResolutionMean = undefined
      }
      if (former !== this.dynamicScale) this.resize()
    } else if (this.dynamicScale !== 1) { this.dynamicScale = 1; this.resize() }
    this.samples = this.frameSum = 0
  }
}

