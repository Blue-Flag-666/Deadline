import { FLASH, TICK_HZ } from '../config/defaults.ts'
import type { Audio } from './audio.ts'
import type { FlashEvent } from '../shared/protocol.ts'

export function exposure(event: FlashEvent, viewer: string, visible: (id: string) => boolean) {
  const distance = event.distances[viewer]
  if (viewer === event.owner || !Number.isFinite(distance) || distance > FLASH.maxDistance) return
  if (distance < FLASH.near || visible(event.owner)) return 'full'
  if (distance <= FLASH.peripheral) return 'edges'
}

// Only the race canvas sits below this layer. HUD, map and controls remain live.
export class FlashScreen {
  private layer: HTMLElement
  private started?: number
  private full = false
  private gpu?: GPUCanvasContext
  constructor(layer: HTMLElement) { this.layer = layer }

  hit(tick: number, kind: 'full' | 'edges', audio?: Audio) {
    if (this.full && kind === 'edges' && this.started !== undefined
        && tick - this.started < (FLASH.hold + FLASH.fade) * TICK_HZ) return
    this.clear(audio)
    this.started = tick
    this.full = kind === 'full'
  }

  clear(audio?: Audio) {
    if (this.started === undefined) return
    this.started = undefined
    this.layer.hidden = true
    this.layer.replaceChildren()
    this.gpu?.unconfigure()
    this.gpu = undefined
    audio?.stopRinging()
  }

  // Run immediately after scene submission, before the browser discards the
  // drawing buffer. Only the reduced setting needs a single scene copy.
  draw(world: HTMLCanvasElement, tick: number, reduced: boolean, audio?: Audio) {
    if (this.started === undefined) return
    const elapsed = Math.max(0, (tick - this.started) / TICK_HZ)
    const opacity = Math.min(1, (FLASH.hold + FLASH.fade - elapsed) / FLASH.fade)
    if (opacity <= 0) { this.clear(audio); return }
    if (this.full) audio?.ring(elapsed)
    const mode = this.full ? (reduced ? 'freeze' : world.dataset.dynamicRange === 'HDR' ? 'hdr' : 'white') : 'edges'
    const layer = this.layer
    if (layer.hidden || layer.dataset.mode !== mode) {
      layer.replaceChildren()
      this.gpu?.unconfigure()
      this.gpu = undefined
      layer.dataset.mode = mode
      layer.hidden = false
      if (mode === 'freeze') {
        const image = document.createElement('canvas')
        const scale = Math.min(1, 1440 / world.width, 900 / world.height)
        image.width = Math.round(world.width * scale)
        image.height = Math.round(world.height * scale)
        const ctx = image.getContext('2d')
        ctx?.drawImage(world, 0, 0, image.width, image.height)
        layer.append(image)
      } else if (mode === 'hdr') this.highWhite(world)
    }
    layer.style.opacity = String(opacity * (reduced && !this.full ? .45 : 1))
    layer.classList.toggle('bright', this.full && opacity >= (reduced ? .8 : .45))
  }

  private highWhite(world: HTMLCanvasElement) {
    // Stretch a single extended-range white pixel. Keep the SDR background
    // as a fallback if the device or presentation mode changes mid-race.
    try {
      const config = (world.getContext('webgpu') as unknown as GPUCanvasContext).getConfiguration()
      if (config?.format !== 'rgba16float' || config.toneMapping?.mode !== 'extended') return
      const white = document.createElement('canvas')
      white.width = white.height = 1
      const gpu = this.gpu = white.getContext('webgpu') as unknown as GPUCanvasContext
      gpu.configure({ ...config, usage: 0x02 | 0x10 })
      // RGBA16F: (3, 3, 3, 1). The display maps this to available headroom.
      config.device.queue.writeTexture({ texture: gpu.getCurrentTexture() },
        new Uint16Array([0x4200, 0x4200, 0x4200, 0x3c00]), { bytesPerRow: 8 }, [1, 1, 1])
      this.layer.append(white)
    } catch { this.gpu = undefined }
  }
}
