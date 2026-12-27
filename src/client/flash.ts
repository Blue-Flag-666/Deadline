import { FLASH, TICK_HZ } from '../config/defaults.ts'
import type { Audio } from './audio.ts'
import type { FlashEvent } from '../shared/protocol.ts'

export function exposure(event: FlashEvent, viewer: string, visible: (id: string) => boolean) {
  const distance = event.distances[viewer]
  if (viewer === event.owner || !Number.isFinite(distance) || distance > FLASH.maxDistance) return
  if (distance < FLASH.near || visible(event.owner)) return 'full'
  if (distance <= FLASH.peripheral) return 'edges'
}

// The HUD sits above the effect. Radar visibility follows simulation ticks, even in reduced mode.
export class FlashScreen {
  private layer: HTMLElement
  private endTick?: number
  private full = false
  private capture = false
  private gpu?: GPUCanvasContext
  constructor(layer: HTMLElement) { this.layer = layer }

  blindedAt(tick: number) {
    return this.full && this.endTick !== undefined && tick < this.endTick
  }

  hit(tick: number, kind: 'full' | 'edges', audio?: Audio) {
    const full = kind === 'full'
    const end = tick + (FLASH.hold + FLASH.fade) * TICK_HZ
    if (this.endTick !== undefined) {
      if (!full && this.blindedAt(tick)) return
      if (this.full === full && end <= this.endTick) return
    }
    // Extend an uninterrupted white field in place. Once recovery starts,
    // a fresh hit also takes a new still in reduced mode.
    if (full && (!this.full || this.endTick === undefined || tick >= this.endTick - FLASH.fade * TICK_HZ)) {
      this.capture = true
    }
    if (this.full) audio?.stopRinging()
    this.endTick = end
    this.full = full
  }

  clear(audio?: Audio) {
    if (this.endTick === undefined) return
    this.endTick = undefined
    this.full = this.capture = false
    this.layer.hidden = true
    this.layer.replaceChildren()
    this.gpu?.unconfigure()
    this.gpu = undefined
    audio?.stopRinging()
  }

  // Run immediately after scene submission, before the browser discards the
  // drawing buffer. Only the reduced setting needs a single scene copy.
  draw(world: HTMLCanvasElement, tick: number, reduced: boolean, audio?: Audio) {
    if (this.endTick === undefined) return
    const remaining = (this.endTick - tick) / TICK_HZ
    if (remaining <= 0) { this.clear(audio); return }
    const opacity = Math.min(1, remaining / FLASH.fade)
    if (this.full) audio?.ring(Math.max(0, FLASH.hold + FLASH.fade - remaining))
    const mode = this.full ? (reduced ? 'freeze' : world.dataset.dynamicRange === 'HDR' ? 'hdr' : 'white') : 'edges'
    const layer = this.layer
    if (layer.hidden || layer.dataset.mode !== mode || (mode === 'freeze' && this.capture)) {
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
    this.capture = false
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
