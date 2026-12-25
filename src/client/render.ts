import { Engine } from '@babylonjs/core/Engines/engine'
import { lightBikeFinishes } from './bikeReflections'
import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine'
import type { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine'
import '@babylonjs/core/Engines/Extensions/engine.query'
import { EngineInstrumentation } from '@babylonjs/core/Instrumentation/engineInstrumentation'
import type { PerfCounter } from '@babylonjs/core/Misc/perfCounter'
import { Scene } from '@babylonjs/core/scene'
import { Camera } from '@babylonjs/core/Cameras/camera'
import { Ray } from '@babylonjs/core/Culling/ray.core'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color'
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector'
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
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { TransformNode } from '@babylonjs/core/Meshes/transformNode'
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder'
import { CreateTorus } from '@babylonjs/core/Meshes/Builders/torusBuilder'
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder'
import { CreateGround } from '@babylonjs/core/Meshes/Builders/groundBuilder'
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder'
import { CAMERA, COLORS, NEON_LIGHT, PHYSICS as P, SKILL_BALL, TICK_HZ } from '../config/defaults.ts'
import type { Arena, Point, Ramp } from '../shared/maps.ts'
import { blockedByTerrain, bowlArcRadius, bowlHeight, bowlSlope } from '../shared/maps.ts'
import type { Elimination, Rider, Skill, SkillBall, Trail } from '../shared/protocol.ts'
import { bodyAngles, clamp, trailPoint } from '../shared/physics.ts'
import type { Art } from './art.ts'
import { ChaseCollision, RAIL } from './cameraCollision.ts'
import { Horizon } from './horizon.ts'
import { GroundLight } from './groundLight.ts'
import { canTryHdr, configureHdr, hdrDisplay, HdrEmission, hdrFormat } from './hdr.ts'
import { TeamMarkers } from './teamMarkers.ts'
import { RaceEffects } from './raceEffects.ts'
import { TrailMeshes } from './trailMeshes.ts'
import { Resolution } from './resolution.ts'
import { SHOWCASE, showcasePose, type ShowcaseJump } from './showcase.ts'

export type Graphics = { scale: number; bloom: boolean; shadows: boolean; particles: boolean; dynamic: boolean;
  fps: number; shake: boolean; reduceFlash: boolean; backend: 'webgpu' | 'webgl'; hdr: 'auto' | 'off' }
type RenderSettings = Graphics & { automaticTouch: boolean }
export type RenderTiming = { drawCalls: number; trailUploadMs: number; trailUploadBytes: number; sceneSubmitMs: number;
  gpuFrameMs?: number; gpuPassMs?: number }
type Grips = { left: Vector3; right: Vector3; leftYaw?: number; rightYaw?: number }
type Bike = { root: TransformNode; body: TransformNode; wheels: TransformNode[]; yaw: number; grounded: boolean; suspension: number;
  detail?: TransformNode; silhouette: Mesh[]; distant: boolean; simpleGlow: boolean;
  cockpit: Vector3; steering?: TransformNode;
  shadowCasters: Mesh[]; runningLights?: StandardMaterial; lightColor: Color3; brakeLight?: StandardMaterial; brakeGlow: number;
  driver?: BikeDriver }
type ShoulderRig = { bone: TransformNode; rest: Vector3; axis: Vector3; target: Vector3; side: number; length: number }
type BikeDriver = { root: TransformNode; detail: TransformNode; low?: TransformNode; head: TransformNode[]; eye?: Vector3;
  neck?: TransformNode; collar?: TransformNode;
  arms: { pivot: TransformNode; grip: Vector3; direction: Vector3; hand?: TransformNode; wristYaw: number; shoulder?: ShoulderRig }[] }
type BallVisual = { root: TransformNode; shell: Mesh; core: Mesh; ring: Mesh; mark: TransformNode; bars: Mesh[]; y: number; skill?: Skill }
const tailLightColor = Color3.FromHexString(NEON_LIGHT.tailColor)
const brakeLightColor = Color3.FromHexString(NEON_LIGHT.brakeColor).scale(NEON_LIGHT.brakeEmission)
const SHOWCASE_HZ = 18
const SHOWCASE_TRAIL = 23
const SHOWCASE_COLORS = [0, 1]

function showcaseTrailEnd(time: number, side: number, jump?: ShowcaseJump): Point {
  const pose = showcasePose(time, side, jump)
  const delta = showcasePose(time + .06, side, jump).yaw - pose.yaw
  return trailPoint(undefined, pose, -Math.atan2(pose.vy, pose.speed),
    clamp(-Math.atan2(Math.sin(delta), Math.cos(delta)) * 7.8, -.41, .41))
}

export class View {
  readonly scene: Scene
  readonly camera: FreeCamera
  readonly art: Art
  private readonly instrumentation: SceneInstrumentation
  private readonly gpuCounter?: PerfCounter
  private gpuTimingCount = 0
  private readonly chase = new ChaseCollision()
  private chaseTarget?: string
  private chaseRear = false
  private framingSpeed = 0
  private arena?: Arena
  private level: (Mesh | TransformNode)[] = []
  private readonly horizon: Horizon
  private readonly groundLight: GroundLight
  private readonly lightPulses = new Float32Array(COLORS.length)
  private teamMarkers?: TeamMarkers
  private bikes = new Map<string, Bike>()
  private readonly glowBikes = new WeakMap<AbstractMesh, Bike>()
  readonly bikeTilt = (id: string) => {
    const rotation = this.bikes.get(id)?.body.rotation
    // Vertical component of the bike's up vector, independent of heading.
    return rotation ? Math.acos(Math.cos(rotation.x) * Math.cos(rotation.z)) : 0
  }
  private readonly trailBodyMatrix = (id: string) => this.bikes.get(id)!.body.computeWorldMatrix(true)
  private tails: TrailMeshes
  private materials = new Map<string, StandardMaterial>()
  private glow?: GlowLayer
  private shadow?: ShadowGenerator
  private sun: DirectionalLight
  private boundary?: { mesh: Mesh; positions: Float32Array }
  private boundaryRadius = -1
  private boundaryWall?: Mesh
  private boundaryTexture?: DynamicTexture
  readonly effects: RaceEffects
  private skillBalls = new Map<string, BallVisual>()
  private showcaseTime = 0
  private showcaseSample = -SHOWCASE_TRAIL
  private showcaseSide = 1
  private showcaseNextAttempt = SHOWCASE.attemptInterval
  private showcaseJump?: ShowcaseJump
  readonly reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  private shake = 0
  private readonly resolution = new Resolution()
  private bikeModel?: Awaited<ReturnType<typeof import('@babylonjs/core/Loading/sceneLoader').LoadAssetContainerAsync>>
  private driverModel?: View['bikeModel']
  modelSource = 'builtin'
  driverSource = 'none'
  arenaModelSource = 'builtin'
  private arenaModel?: View['bikeModel']
  private levelRevision = 0
  private readonly graphics: RenderSettings
  constructor(readonly engine: AbstractEngine, art: Art, graphics: RenderSettings, measureGpu: boolean, private readonly hdrSurface: boolean) {
    this.graphics = { ...graphics }
    this.resolution.configure(graphics.scale, graphics.dynamic, graphics.automaticTouch)
    this.art = art
    this.scene = new Scene(engine)
    this.horizon = new Horizon(this.scene)
    this.groundLight = new GroundLight(this.scene)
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
    this.tails = new TrailMeshes(this.scene, (color, safe) => {
      const emission = this.hdrSurface && !safe ? NEON_LIGHT.hdrWallEmission : NEON_LIGHT.wallEmission
      const material = this.mat('light wall', COLORS[color % COLORS.length],
        emission * (safe ? .62 : 1), safe ? NEON_LIGHT.allyOpacity : 1)
      material.disableLighting = true
      return material
    })
    this.effects = new RaceEffects(this.scene, art.explosion)
    const fog = Color3.FromHexString(art.theme.fog)
    this.scene.clearColor = new Color4(fog.r, fog.g, fog.b, 1)
    this.scene.fogColor = fog
    this.scene.fogMode = Scene.FOGMODE_EXP2
    this.scene.fogDensity = .0037
    this.camera = new FreeCamera('rider-camera', new Vector3(0, 4, -10), this.scene)
    this.camera.fovMode = Camera.FOVMODE_HORIZONTAL_FIXED
    this.camera.fov = CAMERA.fovDegrees * Math.PI / 180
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
  static async create(canvas: HTMLCanvasElement, art: Art, graphics: RenderSettings, measureGpu: boolean) {
    let engine: AbstractEngine | undefined
    let hdrSurface = false
    if (graphics.backend === 'webgpu' && window.isSecureContext && ('gpu' in navigator)) {
      try {
        const [{ WebGPUEngine }] = await Promise.all([
          import('@babylonjs/core/Engines/webgpuEngine'),
          import('@babylonjs/core/Engines/WebGPU/Extensions/index'),
        ])
        if (await WebGPUEngine.IsSupportedAsync) {
          const tryHdr = graphics.hdr === 'auto' && canTryHdr()
          // Most displays go directly to the native 8-bit swap chain. If only
          // HDR fails, retry WebGPU in SDR before falling back to WebGL 2.
          for (const hdr of tryHdr ? [true, false] : [false]) {
            let candidate: WebGPUEngine | undefined
            try {
              candidate = new WebGPUEngine(canvas, { antialias: true, enableAllFeatures: false, powerPreference: 'high-performance',
                swapChainFormat: hdr ? hdrFormat : undefined,
                deviceDescriptor: measureGpu ? { requiredFeatures: ['timestamp-query'] } : undefined })
              await candidate.initAsync()
              if (hdr && !await configureHdr(canvas, true)) throw new Error('HDR canvas unavailable')
              engine = candidate
              hdrSurface = hdr
              break
            } catch (error) {
              console.warn(hdr ? 'WebGPU HDR' : 'WebGPU', error)
              try { candidate?.dispose() } catch (disposeError) { console.warn('WebGPU cleanup', disposeError) }
              // An acquired canvas cannot be reused for WebGL.
              const replacement = canvas.cloneNode(false) as HTMLCanvasElement
              canvas.replaceWith(replacement)
              canvas = replacement
            }
          }
        }
      } catch (error) {
        console.warn('WebGPU', error)
      }
    }
    if (!engine) {
      const webgl = new Engine(canvas, true, { stencil: true, preserveDrawingBuffer: false, powerPreference: 'high-performance' })
      if (webgl.webGLVersion < 2) { webgl.dispose(); throw new Error('此浏览器需要启用 WebGL 2') }
      engine = webgl
    }
    const view = new View(engine, art, graphics, measureGpu, hdrSurface)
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
    if (view.driverModel && art.driver) view.driverSource = art.driver
    lightBikeFinishes(view.scene, [view.bikeModel, view.driverModel])
    return view
  }
  bindDynamicRange(canvas: HTMLCanvasElement, changed: () => void) {
    canvas.dataset.dynamicRange = this.hdrSurface ? 'HDR' : 'SDR'
    if (!this.hdrSurface) return
    // A restored device gets Babylon's standard presentation configuration.
    // Keep the existing attachments when moving a live match between screens.
    const update = async () => {
      const enabled = hdrDisplay.matches
      const configured = await configureHdr(canvas, enabled).catch(() => false)
      if (enabled !== hdrDisplay.matches) return
      if (!configured && enabled) {
        await configureHdr(canvas, false).catch(() => false)
        if (!hdrDisplay.matches) return
      }
      canvas.dataset.dynamicRange = configured && enabled ? 'HDR' : 'SDR'
      changed()
    }
    this.engine.onContextRestoredObservable.add(update)
    hdrDisplay.addEventListener('change', update)
    this.engine.onDisposeObservable.addOnce(() => hdrDisplay.removeEventListener('change', update))
    if (!hdrDisplay.matches) void update()
  }
  adapterInfo() {
    const engine = this.engine as AbstractEngine & { getInfo?: () => { vendor: string; renderer: string; version: string } }
    return engine.isWebGPU ? engine.getInfo?.() : (engine as Engine).getGlInfo()
  }
  async loadModel(url: string) {
    const { loadGlb } = await import('./models.ts')
    return loadGlb(url, this.scene)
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
    if (this.hdrSurface && emission > 1 && alpha === 1) new HdrEmission(material)
    this.materials.set(key, material)
    return material
  }
  apply(graphics: RenderSettings) {
    if (graphics.scale !== this.graphics.scale || graphics.dynamic !== this.graphics.dynamic ||
        graphics.automaticTouch !== this.graphics.automaticTouch) {
      this.resolution.configure(graphics.scale, graphics.dynamic, graphics.automaticTouch)
    } else if (graphics.bloom !== this.graphics.bloom || graphics.shadows !== this.graphics.shadows) {
      this.resolution.reset()
    }
    Object.assign(this.graphics, graphics)
    if (graphics.bloom && !this.glow) {
      this.glow = new GlowLayer('emissive bleed', this.scene, { mainTextureRatio: .42, blurKernelSize: NEON_LIGHT.bloomKernel })
      this.glow.intensity = this.hdrSurface ? .36 : .55
      // The bloom buffer is already downsampled. Submit each visible rider
      // once with its opaque silhouette and matching lights, preserving depth.
      const visible: AbstractMesh[] = []
      const included = new Set<Bike>()
      this.glow.mainTexture.getCustomRenderList = (_, active, count) => {
        visible.length = 0
        included.clear()
        if (!active) return null
        for (let i = 0; i < count; i++) {
          const mesh = active[i]
          const bike = this.glowBikes.get(mesh)
          if (!bike?.simpleGlow) visible.push(mesh)
          else if (!included.has(bike)) {
            included.add(bike)
            visible.push(...bike.silhouette)
          }
        }
        return visible
      }
      this.glow.addExcludedMesh(this.horizon.mesh)
      this.glow.addExcludedMesh(this.groundLight.mesh)
      if (this.teamMarkers) this.glow.addExcludedMesh(this.teamMarkers.mesh)
      this.glow.addExcludedMesh(this.effects.mesh)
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
    this.resize()
  }
  resize() {
    const level = 1 / this.resolution.scale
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
      texture.wrapU = Texture.WRAP_ADDRESSMODE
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
    if (this.arena?.bowlDepth) {
      mesh.position.y = bowlHeight(this.arena, radius) + .1
      if (this.boundaryWall) this.boundaryWall.position.y = mesh.position.y + 17.85
    }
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
  private barrierPanels(port: boolean, repeats: number) {
    const material = this.mat('impact panels ' + repeats, port ? '#ffc680' : '#7edcff')
    if (material.emissiveTexture) return material
    const texture = new DynamicTexture('impact panels', { width: 512, height: 128 }, this.scene, true)
    const ctx = texture.getContext()
    const wash = ctx.createLinearGradient(0, 0, 0, 128)
    wash.addColorStop(0, port ? '#493b37' : '#25465f')
    wash.addColorStop(.18, port ? '#272b38' : '#14283e')
    wash.addColorStop(1, '#080f1e')
    ctx.fillStyle = wash
    ctx.fillRect(0, 0, 512, 128)
    for (let x = 0; x < 512; x += 128) {
      ctx.fillStyle = '#050c18'
      ctx.fillRect(x, 0, 4, 128)
      ctx.fillRect(x + 10, 95, 108, 8)
      ctx.fillStyle = '#668daa70'
      ctx.fillRect(x + 4, 9, 1, 97)
      ctx.fillRect(x + 10, 95, 108, 1)
      for (const edge of [12, 115]) ctx.fillRect(x + edge, 18, 3, 3)
    }
    ctx.fillStyle = '#030a12'
    ctx.fillRect(0, 111, 512, 13)
    ctx.fillStyle = port ? '#ffb762' : '#72cbed'
    ctx.fillRect(19, 115, 61, 4)
    ctx.fillRect(432, 115, 61, 4)
    ctx.strokeStyle = port ? '#f5ac65' : '#66a9c7'
    ctx.lineWidth = 6
    for (const side of [-1, 1]) for (let n = 0; n < 3; n++) {
      const x = 256 + side * (143 + n * 22)
      ctx.beginPath()
      ctx.moveTo(x, 34)
      ctx.lineTo(x + side * 14, 55)
      ctx.lineTo(x, 76)
      ctx.stroke()
    }
    texture.wrapU = Texture.WRAP_ADDRESSMODE
    texture.uScale = repeats
    texture.level = .85
    texture.update()
    material.disableLighting = true
    material.emissiveTexture = texture
    return material
  }
  private panelBox(x: number, y: number, z: number, w: number, h: number, d: number, mat: StandardMaterial) {
    const mesh = this.box('barrier', x, y, z, w, h, d, mat)
    // Keep arrows upright on all four faces, independent of box UV orientation.
    const positions = mesh.getVerticesData('position')!, normals = mesh.getVerticesData('normal')!
    const uvs: number[] = []
    for (let i = 0; i < positions.length; i += 3) {
      if (normals[i + 1]) uvs.push(.37, .7)
      else uvs.push(.5 + positions[i] * normals[i + 2] / w - positions[i + 2] * normals[i] / d, .5 + positions[i + 1] / h)
    }
    mesh.setVerticesData('uv', uvs)
    return mesh
  }
  private bowlDeck(arena: Arena) {
    const flat = arena.bowlFlat ?? 0, arc = bowlArcRadius(arena)
    const sweep = Math.asin((arena.half - flat) / arc)
    const length = flat + arc * sweep
    const material = this.mat('bowl deck ' + arena.id, '#ffffff')
    if (!material.diffuseTexture) {
      const texture = new DynamicTexture('vector inlays', 2048, this.scene, true)
      const ctx = texture.getContext()
      ctx.fillStyle = '#07090c'
      ctx.fillRect(0, 0, 2048, 2048)
      ctx.translate(1024, 1024)
      const infield = flat * 1024 / length
      for (let i = 0; i < 64; i++) {
        ctx.rotate(Math.PI / 32)
        ctx.fillStyle = i % 8 ? '#1c2830' : '#326076'
        const start = i % 8 ? infield : 68
        ctx.fillRect(-.75, start, 1.5, 997 - start)
        ctx.fillStyle = '#48e7fa'
        ctx.fillRect(-3, 986, 6, i % 8 ? 10 : 29)
        for (const y of [infield, 683, 970]) ctx.fillRect(-14, y, 28, 2)
        if (i % 4 === 0) {
          for (const y of [infield + 9, 678, 922]) {
            ctx.beginPath()
            ctx.moveTo(-9, y + 8)
            ctx.lineTo(0, y)
            ctx.lineTo(9, y + 8)
            ctx.strokeStyle = '#39879b'
            ctx.lineWidth = 3
            ctx.stroke()
          }
        }
      }
      for (let i = 1; i <= 32; i++) {
        ctx.beginPath()
        ctx.arc(0, 0, i === 8 ? infield : i * 32 - 2, 0, Math.PI * 2)
        ctx.strokeStyle = i === 32 ? '#54edfc' : i === 8 ? '#48b7c8' : i % 4 ? '#1a242c' : '#39667a'
        ctx.lineWidth = i === 32 ? 6 : i === 8 ? 2.5 : 1.6
        ctx.stroke()
      }
      texture.anisotropicFilteringLevel = 8
      texture.update()
      material.diffuseTexture = texture
      material.specularColor.set(.045, .059, .075)
      material.emissiveTexture = texture
      material.emissiveColor.set(.23, .27, .3)
    }
    const positions = [0, 0, 0], normals = [0, 1, 0], uvs = [.5, .5], indices: number[] = []
    // Equal arc steps concentrate geometry at the lip and keep the inlays
    // evenly spaced along the riding surface, even on the steepest section.
    const segments = 384, rings = 128
    const flatRows = Math.min(rings - 1, Math.round(rings * flat / length))
    for (let row = 1; row <= rings; row++) {
      const angleOnSlope = sweep * Math.max(0, row - flatRows) / (rings - flatRows)
      const radius = row <= flatRows ? flat * row / flatRows : flat + arc * Math.sin(angleOnSlope)
      const uvRadius = (row <= flatRows ? radius : flat + arc * angleOnSlope) / (2 * length)
      const y = bowlHeight(arena, radius)
      const slope = bowlSlope(arena, radius, 0, 1, 0)
      const up = 1 / Math.hypot(1, slope)
      const start = 1 + (row - 1) * segments
      for (let i = 0; i < segments; i++) {
        const angle = i * Math.PI * 2 / segments
        const x = Math.cos(angle), z = Math.sin(angle)
        positions.push(x * radius, y, z * radius)
        normals.push(-x * slope * up, up, -z * slope * up)
        uvs.push(.5 + x * uvRadius, .5 + z * uvRadius)
        const a = start + i, b = start + (i + 1) % segments
        if (row === 1) indices.push(0, a, b)
        else indices.push(a - segments, a, b, a - segments, b, b - segments)
      }
    }
    const data = new VertexData()
    data.positions = positions
    data.normals = normals
    data.uvs = uvs
    data.indices = indices
    const deck = new Mesh('bowl deck', this.scene)
    data.applyToMesh(deck)
    deck.material = material
    deck.receiveShadows = true
    return deck
  }
  arenaScene(arena: Arena) {
    this.resolution.reset()
    this.chase.reset()
    this.framingSpeed = 0
    this.clearRace()
    if (this.arena === arena) {
      this.boundary?.mesh.setEnabled(false)
      this.boundaryWall?.setEnabled(false)
      return
    }
    const revision = ++this.levelRevision
    this.arena = arena
    this.horizon.setArena(arena.id, this.art.theme.fog)
    this.scene.fogDensity = arena.bowlDepth ? .00155 : .0037
    this.arenaModelSource = 'builtin'
    this.arenaModel?.dispose()
    this.arenaModel = undefined
    if (this.boundary) this.glow?.removeExcludedMesh(this.boundary.mesh)
    for (const mesh of this.level) mesh.dispose()
    this.level = []
    this.boundary = this.zoneLine(arena)
    this.boundaryRadius = -1
    this.boundaryWall = this.zoneWall(arena)
    this.level.push(this.boundary.mesh, this.boundaryWall)
    if (arena.bowlDepth) {
      this.level.push(this.bowlDeck(arena))
      return
    }
    const isPort = arena.id === 'relay'
    const mat = this.mat('deck ' + arena.id, this.art.theme.floor)
    if (!mat.diffuseTexture) {
      const texture = new DynamicTexture('deck grid', 1024, this.scene, true)
      const ctx = texture.getContext()
      ctx.fillStyle = this.art.theme.floor
      ctx.fillRect(0, 0, 1024, 1024)
      for (let y = 0; y < 1024; y += 128) for (let x = 0; x < 1024; x += 128) {
        const sheen = ctx.createLinearGradient(x, y, x + 78, y + 128)
        sheen.addColorStop(0, (x / 128 + y / 128) % 2 ? '#6d93af10' : '#486a800e')
        sheen.addColorStop(1, '#030b181a')
        ctx.fillStyle = sheen
        ctx.fillRect(x, y, 128, 128)
        ctx.strokeStyle = '#030b18b0'
        ctx.lineWidth = 2
        ctx.strokeRect(x + 1, y + 1, 126, 126)
        ctx.strokeStyle = isPort ? '#96a9ac28' : '#658ca839'
        ctx.lineWidth = 1
        ctx.strokeRect(x + 2.5, y + 2.5, 123, 123)
        ctx.fillStyle = '#9fbcd042'
        for (const offset of [8, 119]) {
          ctx.fillRect(x + offset, y + 8, 1.5, 1.5)
          ctx.fillRect(x + offset, y + 119, 1.5, 1.5)
        }
        if (!(x % 256) && !(y % 256)) {
          ctx.fillStyle = isPort ? '#f3bb7c8a' : '#8ccbe979'
          ctx.fillRect(x + 8, y + 8, 13, 2)
          ctx.fillRect(x + 8, y + 8, 2, 13)
          for (let mark = 0; mark < 3; mark++) ctx.fillRect(x + 100 + mark * 5, y + 2, 2, 4)
        }
      }
      texture.wrapU = texture.wrapV = Texture.WRAP_ADDRESSMODE
      texture.uScale = texture.vScale = 4
      texture.anisotropicFilteringLevel = 8
      texture.update()
      mat.diffuseColor.setAll(.49)
      mat.specularColor.set(.012, .018, .025)
      mat.specularPower = 16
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
    const rampPaint = this.mat('ramp paint', isPort ? '#ffb568' : '#87dbff', .79)
    const perimeter = this.barrierPanels(isPort, 16)
    const fascia = this.barrierPanels(isPort, 1)
    const deadLight = this.mat('skyline light', '#266681', .67)
    const pad = this.mat('industrial', isPort ? '#36414b' : '#253c51')
    this.level.push(this.box('platform', 0, -1.85, 0, half * 2.04, 3.6, half * 2.04, foundation))
    const scenery = isPort ? this.portScenery(half, foundation, rail, service) : []
    const collisionScenery: Mesh[] = []
    const joints = this.mat('deck joints', isPort ? '#24303a' : '#18364c', .06)
    for (let i = -7; i <= 7; i++) {
      const offset = i * half / 8
      scenery.push(this.box('deck joint', offset, .011, 0, .058, .018, half * 1.99, joints))
      scenery.push(this.box('deck joint', 0, .011, offset, half * 1.99, .018, .058, joints))
    }
    const step = half / 18
    for (let i = -18; i <= 18; i += 3) {
      for (const side of [-1, 1]) {
        scenery.push(this.box('sector stripe', i * step, .019, side * (half * .47), step * .48, .027, .16, service))
        scenery.push(this.box('sector stripe', side * (half * .47), .019, i * step, .16, .027, step * .48, service))
      }
    }
    // The inside face of the panel matches the physical track limit.
    for (const side of [-1, 1]) {
      const edge = (half + RAIL.width / 2) * side
      scenery.push(this.panelBox(edge, .57, 0, RAIL.width, 1.2, (half + RAIL.width) * 2, perimeter))
      scenery.push(this.panelBox(0, .57, edge, half * 2, 1.2, RAIL.width, perimeter))
      scenery.push(this.box('track outline', edge, RAIL.top - .05, 0, .24, .1, half * 2 + RAIL.width + .24, trim))
      scenery.push(this.box('track outline', 0, RAIL.top - .05, edge, half * 2 + RAIL.width - .24, .1, .24, trim))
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
      collisionScenery.push(this.panelBox(o.x, o.h / 2, o.z, o.w, o.h, o.d, fascia))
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
    this.teamMarkers?.mesh.setEnabled(false)
    this.showcaseTime = 0
    this.showcaseSample = -SHOWCASE_TRAIL
    this.showcaseSide = 1
    this.showcaseNextAttempt = SHOWCASE.attemptInterval
    this.showcaseJump = undefined
    this.effects.clear()
    this.shake = 0
    this.bikes.clear()
    for (const ball of this.skillBalls.values()) ball.root.dispose()
    this.skillBalls.clear()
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
        const mark = new TransformNode('skill glyph', this.scene)
        mark.parent = root
        const bars = Array.from({ length: 4 }, () => {
          const bar = CreateBox('skill bar', { width: .64, height: .13, depth: .12 }, this.scene)
          bar.parent = mark
          bar.isPickable = false
          return bar
        })
        for (const part of [shell, core, ring]) { part.parent = root; part.isPickable = false }
        visual = { root, shell, core, ring, mark, bars, y }
        this.skillBalls.set(ball.id, visual)
      }
      if (visual.skill !== ball.skill) {
        const color = SKILL_BALL.types[ball.skill].color
        visual.shell.material = this.mat('skill field', color, .83, .26)
        visual.core.material = this.mat('skill core', color, this.hdrSurface ? 1.16 : .88)
        visual.ring.material = this.mat('skill orbit', color, 1.35)
        const highlight = this.mat('skill glyph', '#fcfaff', 1.4)
        visual.bars.forEach((bar, i) => {
          const side = i % 2 ? 1 : -1
          const flash = ball.skill === 'flash'
          bar.position.set(flash ? 0 : .22 * side, flash ? 0 : i < 2 ? -.35 : .35, 0)
          bar.rotation.z = flash ? i * Math.PI / 4 : -side * .72
          bar.scaling.x = flash ? (i % 2 ? 1.55 : 2.25) : 1
          bar.material = highlight
        })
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
    const neon = this.mat('team light', color, NEON_LIGHT.teamEmission)
    const white = this.mat('headlight', '#caf7ff', NEON_LIGHT.headlampEmission)
    const meshes: Mesh[] = []
    const wheels: TransformNode[] = []
    let cockpit = new Vector3(0, .69, .34)
    let grips: Grips | undefined
    const steeringPivot = (position: Vector3) => {
      const node = new TransformNode(id + '-steering', this.scene)
      node.parent = body
      node.position.copyFrom(position)
      return node
    }
    let steering: TransformNode | undefined
    let detail: TransformNode | undefined, low: TransformNode | undefined
    if (this.bikeModel) {
      const model = this.bikeModel.instantiateModelsToScene(name => name, false, { doNotInstantiate: true })
      for (const node of model.rootNodes) node.parent = body
      for (const node of model.rootNodes) for (const mesh of node.getChildMeshes()) if (mesh instanceof Mesh) meshes.push(mesh)
      for (const mesh of meshes) {
        if (mesh.name.match(/glow|accent/i)) mesh.material = neon
        else if (/headlamp lens/i.test(mesh.name)) mesh.material = white
      }
      const descendants = body.getDescendants()
      const distant = descendants.find(node => node.name === 'bike_low')
      if (distant instanceof TransformNode) {
        detail = new TransformNode('detailed chassis', this.scene)
        detail.parent = body
        for (const node of model.rootNodes) node.parent = detail
        low = distant
        low.setParent(body)
      }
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
        for (const side of ['left', 'right'] as const) {
          const end = descendants.find(node => node.name === 'grip_' + side + '_end')
          if (!(end instanceof TransformNode)) continue
          const axis = inBody(end).subtractInPlace(grips[side])
          if (axis.x < 0) axis.scaleInPlace(-1)
          grips[side === 'left' ? 'leftYaw' : 'rightYaw'] = Math.atan2(-axis.z, axis.x)
        }
      }
      if (mount instanceof TransformNode) {
        steering = steeringPivot(inBody(mount))
        if (detail) steering.parent = detail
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
    const brakeLight = rearLenses.length ? this.mat('brake lens', NEON_LIGHT.tailColor, 1).clone(id + '-brake light') : undefined
    for (const lens of rearLenses) lens.material = brakeLight!
    const lights = meshes.filter(mesh => mesh.material === neon)
    // The shadow map has its own render list. Keep the low silhouettes in that
    // pass even at close range, hiding them only from the player's camera.
    const silhouette = meshes.filter(mesh => (low && (mesh === low || mesh.isDescendantOf(low)))
      || (driver?.low && (mesh === driver.low || mesh.isDescendantOf(driver.low))))
    for (const mesh of silhouette) mesh.layerMask = 0
    const shadowCasters = meshes.filter(mesh => mesh.getTotalVertices() > 0
      && mesh.material !== neon && mesh.material !== brakeLight && mesh.material !== white
      && !(detail && mesh.isDescendantOf(detail)) && !(driver?.low && mesh.isDescendantOf(driver.detail)))
    for (const mesh of shadowCasters) this.shadow?.addShadowCaster(mesh, false)
    const runningLights = lights.length ? neon.clone(id + '-running lights') : undefined
    // The per-rider clones animate independently of the source materials.
    if (this.hdrSurface && runningLights) new HdrEmission(runningLights)
    if (this.hdrSurface && brakeLight) new HdrEmission(brakeLight)
    for (const light of lights) light.material = runningLights!
    const bike: Bike = { root, body, wheels, yaw: 0, grounded: true, suspension: 0, cockpit, steering, shadowCasters, driver,
      detail, silhouette, distant: false, simpleGlow: false, runningLights, lightColor: neon.emissiveColor, brakeLight, brakeGlow: 0 }
    if (low && (!driver || driver.low)) {
      for (const mesh of meshes) if (!silhouette.includes(mesh)) this.glowBikes.set(mesh, bike)
    }
    this.bikes.set(id, bike)
    return bike
  }
  private makeDriver(body: TransformNode, grips: Grips | undefined, neon: StandardMaterial, meshes: Mesh[]): BikeDriver | undefined {
    if (!this.driverModel) return
    const root = new TransformNode('mounted driver', this.scene)
    root.parent = body
    const driver = this.driverModel.instantiateModelsToScene(name => name, false, { doNotInstantiate: true })
    root.onDisposeObservable.addOnce(() => {
      for (const skeleton of driver.skeletons) skeleton.dispose()
    })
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
    const headGroup = descendants.find(node => node.name === 'driver_head')
    const head = headGroup instanceof TransformNode ? [headGroup]
      : descendants.filter((node): node is Mesh => node instanceof Mesh && /helmet|visor/i.test(node.name))
    const eyeMarker = descendants.find(node => node.name === 'driver_eye')
    let eye: Vector3 | undefined
    if (eyeMarker instanceof TransformNode) {
      eyeMarker.computeWorldMatrix(true)
      const inBody = body.computeWorldMatrix(true).clone().invert()
      eye = Vector3.TransformCoordinates(eyeMarker.getAbsolutePosition(), inBody)
    }
    let detail = root
    let low: TransformNode | undefined
    if (detailedModel instanceof TransformNode && distantModel instanceof TransformNode) {
      detail = new TransformNode('detailed rider', this.scene)
      detail.parent = root
      detailedModel.setParent(detail)
      low = distantModel
    }
    for (const side of ['left', 'right'] as const) {
      const forearm = descendants.find(node => node.name === 'rider_forearm_' + side)
      const grip = grips?.[side]
      if (!(forearm instanceof TransformNode) || !grip) continue
      const pivot = new TransformNode('driver elbow ' + side, this.scene)
      pivot.parent = detail
      forearm.computeWorldMatrix(true)
      pivot.position.copyFrom(forearm.getAbsolutePosition())
      pivot.rotationQuaternion = Quaternion.Identity()
      forearm.setParent(pivot)
      const glove = descendants.find(node => node.name === 'rider_hand_' + side)
      let hand: TransformNode | undefined
      if (glove instanceof TransformNode) {
        hand = new TransformNode('driver grip ' + side, this.scene)
        hand.parent = detail
        glove.computeWorldMatrix(true)
        hand.position.copyFrom(glove.getAbsolutePosition())
        glove.setParent(hand)
      }
      const wristYaw = side === 'left' ? grips?.leftYaw ?? .14 : grips?.rightYaw ?? -.14
      const bone = descendants.find(node => node.name === 'rider_shoulder_' + side)
      let shoulder: ShoulderRig | undefined
      if (bone instanceof TransformNode && hand) {
        const sign = Math.sign(pivot.position.x)
        const rest = pivot.position.clone()
        const wrist = grip.subtract(new Vector3(Math.sin(wristYaw) * .071, .006, Math.cos(wristYaw) * .071))
        const axis = rest.subtract(new Vector3(sign * .186, .656, .174)).normalize()
        axis.x *= -1
        shoulder = { bone, rest, axis, target: Vector3.Zero(), side: sign, length: Vector3.Distance(rest, wrist) }
      }
      arms.push({ pivot, grip, direction: Vector3.Zero(), hand, wristYaw, shoulder })
    }
    const neck = descendants.find(node => node.name === 'driver_neck')
    const collar = descendants.find(node => node.name === 'rider_collar')
    return { root, detail, low, head, eye, arms,
      collar: collar instanceof TransformNode ? collar : undefined,
      neck: neck instanceof TransformNode ? neck : undefined }
  }
  private selectDetail(bike: Bike, { x, y, z }: Rider, focused: boolean) {
    if (!bike.silhouette.length) return
    const eye = this.camera.position
    const distanceSquared = (x - eye.x) ** 2 + (y - eye.y) ** 2 + (z - eye.z) ** 2
    bike.simpleGlow = !focused && distanceSquared > (bike.simpleGlow ? 6 : 7) ** 2
    // At 90° horizontal FOV the side profile covers about 60 pixels here.
    const range = clamp(this.engine.getRenderWidth() * .022, 21, 48)
    const distant = !focused && distanceSquared > (bike.distant ? range * .82 : range) ** 2
    if (distant === bike.distant) return
    bike.distant = distant
    bike.detail?.setEnabled(!distant)
    if (bike.driver?.low) bike.driver.detail.setEnabled(!distant)
    for (const mesh of bike.silhouette) mesh.layerMask = distant ? this.camera.layerMask : 0
  }
  private poseDriver(bike: Bike) {
    if (!bike.driver) return
    const yaw = bike.steering?.rotation.y ?? 0
    // Aim into the bend while counter-rolling the helmet slightly. The cockpit
    // retains the fixed eye marker so the player's camera stays stable.
    const neck = bike.driver.neck
    if (neck) {
      neck.rotationQuaternion ??= Quaternion.Identity()
      // The imported GLB root mirrors local X relative to the bike.
      Quaternion.RotationYawPitchRollToRef(-yaw * .83, .12 * Math.abs(yaw),
        clamp(bike.body.rotation.z * .31, -.16, .16), neck.rotationQuaternion)
    }
    const s = Math.sin(yaw), c = Math.cos(yaw)
    const x0 = bike.steering?.position.x ?? 0, z0 = bike.steering?.position.z ?? 0
    for (const { pivot, grip, direction, hand, wristYaw, shoulder } of bike.driver.arms) {
      const x = grip.x - x0, z = grip.z - z0
      direction.set(x0 + x * c + z * s, grip.y, z0 - x * s + z * c)
      if (hand) {
        hand.position.copyFrom(direction)
        hand.rotation.y = yaw + wristYaw
        // Refit the sleeve to the back of the glove without stretching the hand.
        direction.x -= Math.sin(hand.rotation.y) * .071
        direction.y -= .006
        direction.z -= Math.cos(hand.rotation.y) * .071
      }
      if (shoulder) {
        // Solve the elbow's fore/aft position on the sphere centred on the wrist.
        const { bone, rest, axis, target, side, length } = shoulder
        const bend = side * yaw
        const elbow = pivot.position
        elbow.x = rest.x + .07 * yaw
        elbow.y = rest.y - .2 * bend + .23 * bend * bend
        const reach = length * length - (direction.x - elbow.x) ** 2 - (direction.y - elbow.y) ** 2
        elbow.z = direction.z - Math.sqrt(Math.max(0, reach))
        target.set(side * .186 - elbow.x, elbow.y - .656, elbow.z - .174).normalize()
        bone.rotationQuaternion ??= Quaternion.Identity()
        Quaternion.FromUnitVectorsToRef(axis, target, bone.rotationQuaternion)
        target.set(-rest.x, rest.y, rest.z).applyRotationQuaternionToRef(bone.rotationQuaternion, bone.position)
        bone.position.set(-elbow.x - bone.position.x, elbow.y - bone.position.y, elbow.z - bone.position.z)
      }
      direction.subtractInPlace(pivot.position)
      const length = direction.length()
      if (length < .001) continue
      pivot.scaling.z = length
      direction.scaleInPlace(1 / length)
      Quaternion.FromUnitVectorsToRef(Vector3.LeftHandedForwardReadOnly, direction, pivot.rotationQuaternion!)
    }
  }
  get trailEnds() { return this.tails.visibleEnds }
  drawRadarTrails(ctx: CanvasRenderingContext2D, target: Rider | undefined, friendlyFire: boolean) {
    this.tails.drawRadar(ctx, target, friendlyFire)
  }
  trailUpdate(trails: Trail[], removedThrough: number, full: boolean, removedOwners?: Record<string, number>) {
    this.tails.update(trails, removedThrough, full, removedOwners)
  }
  explode(event: Elimination, local: boolean) {
    this.effects.explode(event)
    if (local) this.shake = this.art.explosion.shake
  }
  // Query only on detonation, using the last presented camera and bike LOD.
  // A wheel or helmet can still be visible when the centre is off screen.
  canSeeRider(id: string) {
    const root = this.bikes.get(id)?.root
    if (!root?.isEnabled()) return false
    const active = this.scene.getActiveMeshes()
    const parts: AbstractMesh[] = [], solids: AbstractMesh[] = []
    for (let i = 0; i < active.length; i++) {
      const mesh = active.data[i]
      if (!mesh.getTotalVertices() || !mesh.isEnabled() || !mesh.isVisible || !(mesh.layerMask & this.camera.layerMask)) continue
      if (mesh.isDescendantOf(root)) parts.push(mesh)
      else if (mesh.visibility === 1 && mesh.material && !mesh.material.needAlphaBlendingForMesh(mesh)) solids.push(mesh)
    }
    const eye = this.camera.globalPosition
    const ray = new Ray(eye, new Vector3())
    const world = new Vector3(), clip = new Vector3()
    const vp = this.scene.getTransformMatrix()
    const near = this.engine.isNDCHalfZRange ? 0 : -1
    // Avoid repeating a triangle query for every seam of a fully hidden bike.
    // Screen bins shrink with distance and the previous occluder is tried first.
    const bins = new Set<number>()
    const scale = Math.max(1, Vector3.Distance(eye, root.position)) * 5
    const blocks = (solid: AbstractMesh) => {
      const box = solid.getBoundingInfo().boundingBox
      if (!solid.alwaysSelectAsActiveMesh && !ray.intersectsBoxMinMax(box.minimumWorld, box.maximumWorld)) return false
      return this.tails.blocksSight(solid, ray) ?? ray.intersectsMesh(solid, true).hit
    }
    for (const mesh of parts) {
      const vertices = mesh.getVerticesData('position')
      if (!vertices) continue
      const step = 3 * Math.max(1, Math.floor(vertices.length / (3 * 24)))
      for (let i = 0; i < vertices.length; i += step) {
        Vector3.TransformCoordinatesFromFloatsToRef(vertices[i], vertices[i + 1], vertices[i + 2], mesh.getWorldMatrix(), world)
        Vector3.TransformCoordinatesToRef(world, vp, clip)
        if (Math.abs(clip.x) > 1 || Math.abs(clip.y) > 1 || clip.z < near || clip.z > 1) continue
        const bin = Math.floor(clip.x * scale) * 65536 + Math.floor(clip.y * scale)
        if (bins.has(bin)) continue
        // Reject cover cheaply before testing the detailed meshes and trails.
        if (this.arena && !this.arenaModel && blockedByTerrain(this.arena, eye, world)) continue
        bins.add(bin)
        world.subtractToRef(eye, ray.direction)
        ray.length = ray.direction.length()
        ray.direction.normalize()
        const blocker = solids.findIndex(blocks)
        if (blocker < 0) return true
        if (blocker > 0) [solids[0], solids[blocker]] = [solids[blocker], solids[0]]
      }
    }
    return false
  }
  private renderScene() {
    this.engine.beginFrame()
    try {
      this.scene.render()
    } finally {
      this.engine.endFrame()
    }
  }
  race(riders: Rider[], follow: string | undefined, first: boolean, rear: boolean, ring: number, dt: number,
    protectionTick: number, minimumSpeed: number, lookYaw: number, lookPitch: number, localId?: string, localSteer = 0,
    friendlyFire = true) {
    const target = riders.find(r => r.id === follow)
    for (let i = 0; i < riders.length; i++) {
      const r = riders[i]
      const bike = this.getBike(r.id, r.color ?? r.team)
      const protectionLeft = r.protectedUntil - protectionTick
      const cockpit = r.alive && r.id === follow && first
      bike.driver?.root.setEnabled(r.alive)
      if (!r.alive || r.id !== follow || first) bike.root.setEnabled(r.alive)
      if (!r.alive) continue
      this.selectDetail(bike, r, r.id === follow)
      const lightPulse = protectionLeft > 0 ? .69 + .31 * Math.cos(protectionLeft * 5 * Math.PI / TICK_HZ) : 1
      this.lightPulses[i] = lightPulse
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
      if (bike.driver) {
        // Pull the collar behind the eye without clipping nearby gloves or arms.
        if (bike.driver.collar) bike.driver.collar.position.z = cockpit ? -.145 : 0
        for (const part of bike.driver.head) if (part.isEnabled(false) === cockpit) part.setEnabled(!cockpit)
        if (!bike.distant || !bike.driver.low) this.poseDriver(bike)
      }
      if (!bike.grounded && r.grounded) bike.suspension = -.21
      bike.grounded = r.grounded
      bike.suspension *= Math.exp(-9 * dt)
      bike.root.position.set(r.x, r.y, r.z)
      bike.root.rotation.y = r.yaw
      bike.body.position.y = bike.suspension
      const bowl = this.arena?.bowlDepth && r.grounded ? this.arena : undefined
      const rotation = bike.body.rotation
      const angles = bodyAngles(this.arena, r, delta, Math.max(dt, .001), rotation.x, rotation.z)
      rotation.x = angles.pitch
      rotation.z = angles.roll
      if (bowl) {
        // The contact patch stays on the deck. Lift along its normal, not world Y.
        const up = new Vector3(-bowlSlope(bowl, r.x, r.z, 1, 0), 1, -bowlSlope(bowl, r.x, r.z, 0, 1)).normalize()
        bike.root.position.y -= P.halfHeight
        bike.root.position.addInPlace(up.scale(P.halfHeight))
      }
      if (!bike.distant || !bike.detail) {
        const wheelSpin = Quaternion.RotationAxis(Vector3.Right(), r.speed * dt / .43)
        for (const wheel of bike.wheels) wheel.rotationQuaternion?.multiplyInPlace(wheelSpin)
      }
      bike.yaw = r.yaw
    }
    if (this.arena) {
      this.groundLight.update(riders, this.arena, this.lightPulses)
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
    if (target && riders.some(r => r.id !== target.id && r.team === target.team && r.alive)) {
      if (!this.teamMarkers) {
        this.teamMarkers = new TeamMarkers(this.scene)
        this.glow?.addExcludedMesh(this.teamMarkers.mesh)
      }
      this.teamMarkers.draw(this.camera, riders, target)
    } else this.teamMarkers?.mesh.setEnabled(false)
    this.tails.viewAs(friendlyFire ? undefined : target)
    const trailStart = performance.now()
    const trailUploadBytes = this.tails.drawTips(riders, protectionTick, minimumSpeed, this.trailBodyMatrix) + this.tails.flush()
    const trailUploadMs = performance.now() - trailStart
    this.effects.draw(this.camera, dt, this.graphics.particles)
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
    let shake = 0
    if (this.graphics.shake && this.shake > .001) {
      shake = Math.sin(performance.now() * .13) * this.shake
      this.shake *= Math.exp(-8 * dt)
    }
    this.camera.fov = CAMERA.fovDegrees * Math.PI / 180
    this.camera.minZ = first ? .145 : .09
    this.camera.rotation.z = 0
    const bowl = this.arena?.bowlDepth && r.grounded ? this.arena : undefined
    const grade = bowl ? Math.atan(bowlSlope(bowl, r.x, r.z, Math.sin(r.yaw), Math.cos(r.yaw))) : 0
    const bank = bowl ? Math.atan(bowlSlope(bowl, r.x, r.z, Math.cos(r.yaw), -Math.sin(r.yaw)) * Math.cos(grade)) : 0
    const surface = bowl && (grade || bank) ? Quaternion.RotationYawPitchRoll(r.yaw, -grade, bank) : undefined
    const aspect = this.engine.getAspectRatio(this.camera)
    const speed = clamp(r.speed / CAMERA.speedReference, 0, 1)
    this.framingSpeed += (speed - this.framingSpeed) * (1 - Math.exp(-4 * dt))
    if (first || r.id !== this.chaseTarget || rear !== this.chaseRear) {
      this.chase.reset()
      this.chaseTarget = r.id
      this.chaseRear = rear
    }
    if (first) {
      const bike = this.bikes.get(r.id)!
      const eye = bike.driver?.eye ?? bike.cockpit.add(new Vector3(0, .025, -.24))
      Vector3.TransformCoordinatesToRef(eye, bike.body.computeWorldMatrix(true), this.camera.position)
      // Keep the bars in frame on wide screens and look above the shoulder
      // when checking the sides or the road behind the rider.
      const sideLook = Math.sin(lookYaw) ** 2
      const lean = clamp(bike.body.rotation.z - bank, -.55, .55)
      const motion = this.reducedMotion.matches ? 0 : 1
      const forward = rear ? 0 : 1 - sideLook
      const lateral = Math.sin(lean) * .18 * forward + Math.sin(lookYaw) * .115 * sideLook
      const pullback = (.15 * lean * lean + clamp((aspect - 1.5) * .1, 0, .09)) * forward
      this.camera.position.x += Math.cos(r.yaw) * lateral - Math.sin(r.yaw) * pullback
      this.camera.position.z -= Math.sin(r.yaw) * lateral + Math.cos(r.yaw) * pullback
      this.camera.position.y += shake + (rear ? .19 : .146 * sideLook + .073 * lean * lean * forward)
      const depression = rear ? .09 : bike.driver?.eye ? .135 + (.158 + .19 * lean * lean * motion) * forward : .15
      const pitch = clamp(lookPitch, -.57, .53) - depression
      const roll = motion * forward * clamp(lean * .23, -.115, .115)
      if (surface) {
        surface.multiply(Quaternion.RotationYawPitchRoll(yaw - r.yaw, -pitch, roll)).toEulerAnglesToRef(this.camera.rotation)
        return
      }
      const horizontal = Math.cos(pitch)
      this.camera.setTarget(this.camera.position.add(new Vector3(Math.sin(yaw) * horizontal, Math.sin(pitch), Math.cos(yaw) * horizontal)))
      this.camera.rotation.z = roll
    } else {
      const center = new Vector3(r.x, r.y + CAMERA.chaseFocusHeight, r.z)
      // A small azimuth offset keeps the camera beside the trail.
      const azimuth = yaw - CAMERA.chaseYawOffset
      const focusHeight = P.halfHeight + CAMERA.chaseFocusHeight
      const floorOffset = CAMERA.chaseFloor - (surface ? focusHeight : center.y)
      const floorAngle = Math.asin(clamp(floorOffset / CAMERA.chaseDistance, -1, 1))
      const requested = CAMERA.chasePitch - lookPitch
      // Once the orbit touches the deck, slide toward the focus along the deck.
      // Derive travel from the input angle so reversing the drag retraces the same path.
      // Use a fixed angular range so takeoff cannot collapse the slide into one frame.
      const groundAngle = Math.asin((CAMERA.chaseFloor - focusHeight) / CAMERA.chaseDistance)
      const travel = clamp((floorAngle - requested) / (groundAngle + CAMERA.chaseMaxLookUp), 0, 1)
      const minDistance = Math.max(CAMERA.chaseMinDistance, -floorOffset / Math.sin(CAMERA.chaseMaxLookUp))
      const distance = Math.max(Math.min(minDistance, CAMERA.chaseDistance),
        CAMERA.chaseDistance - travel * (CAMERA.chaseDistance - CAMERA.chaseMinDistance))
      const elevation = travel > 0 ? Math.asin(clamp(floorOffset / distance, -1, 1))
        : Math.max(floorAngle, requested + shake / CAMERA.chaseDistance)
      const horizontal = distance * Math.cos(elevation)
      if (surface) {
        const heading = azimuth - r.yaw
        const offset = new Vector3(-Math.sin(heading) * horizontal,
          Math.sin(elevation) * distance + focusHeight, -Math.cos(heading) * horizontal)
        center.set(0, focusHeight, 0).applyRotationQuaternionInPlace(surface)
        center.addInPlaceFromFloats(r.x, r.y - P.halfHeight, r.z)
        offset.applyRotationQuaternionToRef(surface, this.camera.position)
        this.camera.position.addInPlaceFromFloats(r.x, r.y - P.halfHeight, r.z)
      } else {
        this.camera.position.set(center.x - Math.sin(azimuth) * horizontal,
          center.y + Math.sin(elevation) * distance, center.z - Math.cos(azimuth) * horizontal)
      }
      const eye = this.camera.position
      // With a horizontal 90° lens the near plane's half-height is minZ / aspect.
      const margin = this.camera.minZ * Math.hypot(1, 1, 1 / aspect) + .025
      if (this.arena) this.chase.resolve(this.arena, center, eye, margin, dt)
      // Hide only the followed bike when a low orbit is inside its body.
      const inside = eye.y - center.y < 1 && Vector3.DistanceSquared(eye, center) < 1.4 ** 2
      this.bikes.get(r.id)!.root.setEnabled(r.alive && !inside)
      // Keep the player's pitch and speed lead independent of wall clearance.
      const lead = CAMERA.chaseLeadMin + (CAMERA.chaseLead - CAMERA.chaseLeadMin)
        * (this.reducedMotion.matches ? .5 : this.framingSpeed)
      const tilt = Math.min(lead, Math.atan(.29 / aspect)) * clamp(elevation / .45, 0, 1)
      if (surface) {
        surface.multiply(Quaternion.RotationYawPitchRoll(azimuth - r.yaw, elevation - tilt, 0)).toEulerAnglesToRef(this.camera.rotation)
        return
      }
      this.camera.rotation.set(elevation - tilt, azimuth, 0)
    }
  }
  menu(dt: number, drivingPreview = false) {
    this.camera.fov = CAMERA.fovDegrees * Math.PI / 180
    this.camera.minZ = .09
    this.camera.rotation.z = 0
    const motion = this.reducedMotion.matches ? 0 : Math.min(dt, .05)
    const t = this.showcaseTime += motion
    if (t >= this.showcaseNextAttempt) {
      this.showcaseNextAttempt += SHOWCASE.attemptInterval
      if (!drivingPreview && Math.random() < SHOWCASE.jumpChance) {
        this.showcaseJump = { start: t, takeoffSide: Math.random() < .5 ? 1 : -1 }
        this.effects.skill(showcasePose(t, this.showcaseJump.takeoffSide), 'jump')
      }
    }
    const jump = this.showcaseJump
    const sideOf = (index: number) => index === 0 ? this.showcaseSide : -this.showcaseSide
    const riders = SHOWCASE_COLORS.map((color, index): Rider => {
      const side = sideOf(index)
      const id = 'showcase-' + index
      const pose = showcasePose(t, side, jump)
      const next = showcasePose(t + .06, side, jump)
      const delta = Math.atan2(Math.sin(next.yaw - pose.yaw), Math.cos(next.yaw - pose.yaw))
      const bike = this.getBike(id, color)
      bike.root.position.set(pose.x, pose.y, pose.z)
      bike.root.rotation.y = pose.yaw
      bike.body.rotation.z = clamp(-delta * 7.8, -.41, .41)
      bike.body.rotation.x += (-Math.atan2(pose.vy, pose.speed) - bike.body.rotation.x) * (1 - Math.exp(-24 * motion))
      if (bike.steering) bike.steering.rotation.y = clamp(delta * 4.1, -.19, .19)
      this.poseDriver(bike)
      if (motion > 0) {
        const spin = Quaternion.RotationAxis(Vector3.Right(), pose.speed * motion / .43)
        for (const wheel of bike.wheels) wheel.rotationQuaternion?.multiplyInPlace(spin)
      }
      return { ...pose, id, name: '', team: color, alive: true, lives: 1, out: 0,
        ack: 0, kills: 0, protectedUntil: 0, respawnAt: 0 }
    })
    const sample = Math.floor(t * SHOWCASE_HZ)
    if (sample > this.showcaseSample) {
      const segments: Trail[] = []
      let id = this.tails.latest
      for (let tick = this.showcaseSample + 1; tick <= sample; tick++) {
        for (const [index, rider] of riders.entries()) {
          const side = sideOf(index)
          segments.push({ id: ++id, owner: rider.id, team: rider.team,
            a: showcaseTrailEnd((tick - 1) / SHOWCASE_HZ, side, jump), b: showcaseTrailEnd(tick / SHOWCASE_HZ, side, jump), until: Infinity })
        }
      }
      this.showcaseSample = sample
      this.trailUpdate(segments, Math.max(0, id - SHOWCASE_TRAIL * riders.length), false)
    }
    this.tails.drawTips(riders, 0, 0, this.trailBodyMatrix)
    this.tails.flush()
    if (this.arena) this.groundLight.update(riders, this.arena)

    if (jump) {
      // Keep the outgoing lane assignment until the trail has sampled the landing.
      if (this.showcaseSample / SHOWCASE_HZ >= jump.start + SHOWCASE.jumpDuration) {
        this.showcaseSide *= -1
        this.showcaseJump = undefined
      }
    }
    // The layout editor follows a real showcase bike without starting a match.
    if (drivingPreview) this.track(riders[0], false, false, motion, 0, 0)
    else this.showcaseCamera(t, riders)
    this.boundary?.mesh.setEnabled(false)
    this.boundaryWall?.setEnabled(false)
    this.effects.draw(this.camera, motion, this.graphics.particles)
    this.renderScene()
  }
  private showcaseCamera(t: number, riders: Rider[]) {
    const angle = t * SHOWCASE.spin
    const sin = Math.sin(angle), cos = Math.cos(angle)
    const x = sin * SHOWCASE.radius, z = cos * SHOWCASE.radius
    const aspect = this.engine.getRenderWidth() / this.engine.getRenderHeight()
    const portrait = aspect <= 1
    const lift = Math.max(...riders.map(rider => rider.y)) - P.halfHeight
    // Leave the right wheel inside the frame even at the nearest point in the sweep.
    // Portrait places the duel between the title and buttons, pulling back on jumps.
    const pullback = lift * lift / SHOWCASE.jumpHeight
    const distance = portrait ? .62 + pullback * .08 : 1 + Math.max(0, aspect - 2.4) * pullback * .1
    const sweep = (7.45 + Math.sin(t * .53) * 1.25) * distance
    const flank = (6.95 + Math.cos(t * .48) * .55) * distance
    const dx = cos * sweep + sin * flank, dz = -sin * sweep + cos * flank
    this.camera.position.set(x + dx, (portrait ? 1.9 : 2.25) + Math.sin(t * .62) * .34 + lift * .28, z + dz)
    const screenOffset = portrait ? .05 : .365
    this.camera.setTarget(new Vector3(x + dz * screenOffset, .64 + lift * (portrait ? .49 : .36), z - dx * screenOffset))
    if (portrait) this.camera.rotation.x += Math.atan(.12 / aspect)
  }
  get renderScale() { return this.resolution.scale }
  measure(dt: number, target: number) {
    if (!this.resolution.sample(dt, target)) return false
    this.resize()
    return true
  }
}

