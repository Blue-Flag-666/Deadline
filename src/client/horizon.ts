import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import type { Scene } from '@babylonjs/core/scene'

const WIDTH = 4096, HEIGHT = 512, HORIZON = 374
const themes = {
  meridian: { haze: '#34477b', accent: '#69cfff', secondary: '#b581ff', layers: ['#27385c', '#152741', '#0a152b'] },
  relay: { haze: '#694154', accent: '#ffae69', secondary: '#5ad6ea', layers: ['#443247', '#262336', '#111724'] },
  bowl: { haze: '#1e647c', accent: '#69f9fd', secondary: '#8b93ff', layers: ['#1e4259', '#14324d', '#0a1d32'] },
}

// One camera-relative cylinder. A panorama is painted only when the arena
// changes. The silhouette, windows and atmospheric light share one draw.
export class Horizon {
  readonly mesh: Mesh
  private readonly texture: DynamicTexture
  private current = ''
  constructor(scene: Scene) {
    const mesh = this.mesh = new Mesh('distant skyline', scene)
    const data = new VertexData()
    const positions: number[] = [], indices: number[] = [], uvs: number[] = []
    const radius = 360, segments = 96, unit = 2 * Math.PI * radius / WIDTH
    for (let i = 0; i <= segments; i++) {
      const u = i / segments, angle = u * 2 * Math.PI
      const x = radius * Math.sin(angle), z = radius * Math.cos(angle)
      positions.push(x, unit * (HORIZON - HEIGHT), z, x, unit * HORIZON, z)
      uvs.push(u, 0, u, 1)
      const a = 2 * i
      if (i) indices.push(a - 2, a - 1, a, a, a - 1, a + 1)
    }
    data.positions = positions
    data.indices = indices
    data.uvs = uvs
    data.applyToMesh(mesh)
    mesh.isPickable = false
    mesh.infiniteDistance = true
    mesh.applyFog = false
    const mat = new StandardMaterial('night atmosphere', scene)
    mat.disableLighting = true
    mat.backFaceCulling = false
    const factor = scene.getEngine().getCaps().maxTextureSize >= WIDTH ? 1 : .5
    this.texture = new DynamicTexture('horizon panorama', { width: WIDTH * factor, height: HEIGHT * factor }, scene, true)
    mat.emissiveTexture = this.texture
    mesh.material = mat
  }

  setArena(id: string, sky: string) {
    if (id === this.current) return
    this.current = id
    const colors = themes[id as keyof typeof themes] ?? themes.meridian
    const port = id === 'relay'
    const ctx = this.texture.getContext() as CanvasRenderingContext2D
    const scale = this.texture.getSize().width / WIDTH
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    let seed = port ? 4003 : id === 'bowl' ? 1459 : 103
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
    const fill = ctx.createLinearGradient(0, 0, 0, HEIGHT)
    for (const [position, color] of [[0, sky], [.17, sky], [.47, '#101c39'], [.76, colors.haze], [1, sky]] as const) {
      fill.addColorStop(position, color)
    }
    ctx.fillStyle = fill
    ctx.fillRect(0, 0, WIDTH, HEIGHT)
    for (let i = 0; i < 1300; i++) {
      const x = random() * WIDTH, y = 75 + random() * 260, size = random() ** 4
      ctx.fillStyle = size > .8 ? '#aadaff8a' : '#8bcfff50'
      ctx.fillRect(x, y, .55 + size, .6 + size * .5)
    }
    for (let sector = 0; sector < 4; sector++) {
      const x = sector * WIDTH / 4 + 470 + 170 * Math.sin(2 * sector)
      const y = HORIZON + 18, radius = 144 + sector * 11
      const color = sector % 2 ? colors.secondary : colors.accent
      const glow = ctx.createRadialGradient(x, y, 0, x, y, radius * 1.7)
      glow.addColorStop(0, color + 'ac')
      glow.addColorStop(.45, color + '39')
      glow.addColorStop(1, color + '00')
      ctx.fillStyle = glow
      ctx.fillRect(x - 340, y - 340, 680, 400)
      if (port || sector % 2) continue
      for (const [inset, width, opacity] of [[0, 11, '11'], [0, 2, '9b'], [6, 4, '3b'], [16, 1, '70']] as const) {
        ctx.beginPath()
        ctx.arc(x, y, radius - inset, Math.PI, Math.PI * 2)
        ctx.lineWidth = width
        ctx.strokeStyle = color + opacity
        ctx.setLineDash(inset === 6 ? [2, 6] : inset ? [31, 8] : [])
        ctx.stroke()
      }
      ctx.setLineDash([])
    }
    for (const [layer, shade] of colors.layers.entries()) {
      let x = -8
      while (x < WIDTH) {
        const w = Math.floor(7 + random() * (18 + layer * 11))
        const h = (14 + random() ** 2 * 88) * (port ? .72 : 1) * (1 - .17 * layer)
        const top = Math.round(HORIZON - h + layer * 9)
        const light = random() > .6 ? colors.secondary : colors.accent
        ctx.fillStyle = shade
        ctx.fillRect(x, top, w, HEIGHT - top)
        if (h > 45) {
          ctx.fillRect(x + w * .16, top - 5, w * .67, 6)
          ctx.fillRect(x + w * .42, top - 22, 1.3, 20)
          ctx.fillStyle = light + 'c0'
          ctx.fillRect(x + w * .42 - .4, top - 23, 2, 2)
          ctx.fillStyle = light + '64'
          ctx.fillRect(x + 1, top, w - 2, 1)
          if (w > 18) ctx.fillRect(x + w - 3, top + 3, 1.4, h * .7)
        }
        if (layer > 0) {
          for (let floor = top + 4; floor < HORIZON; floor += 5) {
            ctx.fillStyle = random() < .28 ? light + '85' : '#7091bc48'
            if (random() < .66) ctx.fillRect(x + 2, floor, (w - 5) * (.2 + .7 * random()), 1)
          }
        }
        x += w + Math.floor(random() * 5)
      }
    }
    const fade = ctx.createLinearGradient(0, HORIZON - 14, 0, HEIGHT - 10)
    fade.addColorStop(0, sky + '00')
    fade.addColorStop(.32, sky + 'd0')
    fade.addColorStop(1, sky)
    ctx.fillStyle = fade
    ctx.fillRect(0, HORIZON - 14, WIDTH, HEIGHT - HORIZON + 14)
    this.texture.update()
  }
}
