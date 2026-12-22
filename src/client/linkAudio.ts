import { WIN_FADE, WIN_SECONDS, type Victory } from '../shared/soundtrack.ts'
import { inspectAudio } from './audioRange.ts'

export type Media = { url: string; offset: number; blob?: Blob }

export async function clipMedia(clip: Victory, signal: AbortSignal, layout?: Awaited<ReturnType<typeof inspectAudio>>): Promise<Media> {
  const { url, start, seconds = WIN_SECONDS } = clip
  try {
    const index = layout ?? await inspectAudio(url, signal)
    const part = await index?.slice(start, seconds, signal)
    if (part) return { url, ...part }
  } catch { /* The native player can also seek formats without a byte index. */ }
  const end = Math.round((start + seconds) * 1000) / 1000
  return { url: url + '#t=' + start + ',' + end, offset: start }
}

export function clipEnvelope(level: AudioParam, now: number, end: number, seconds: number) {
  const fade = Math.min(WIN_FADE, seconds / 2)
  level.cancelScheduledValues(now)
  level.setValueAtTime(Math.min(1, Math.max(0, (end - now) / fade)), now)
  if (end - fade > now) level.setValueAtTime(1, end - fade)
  level.linearRampToValueAtTime(0, end)
}

// External audio hosts do not always permit Web Audio access. In that case
// use ordinary media playback with the same gain envelope on desktop.
export function linkPlayer(ctx: AudioContext, output: AudioNode, media: Media, volume: () => number) {
  const audio = new window.Audio()
  const gain = ctx.createGain()
  gain.connect(output)
  const blob = media.blob ? URL.createObjectURL(media.blob) : undefined
  const external = !blob && typeof location !== 'undefined' && new URL(media.url).origin !== location.origin
  let timer: number | undefined
  if (external) audio.volume = 0
  if (external && audio.volume === 0) {
    const mix = () => { audio.volume = Math.max(0, Math.min(1, volume() * gain.gain.value)) }
    audio.onplay = () => {
      mix()
      clearInterval(timer)
      timer = window.setInterval(mix, 25)
    }
    audio.onpause = () => clearInterval(timer)
  } else {
    audio.crossOrigin = 'anonymous'
    ctx.createMediaElementSource(audio).connect(gain)
  }
  audio.preload = 'metadata'
  audio.src = blob ?? media.url
  return { audio, gain, offset: media.offset, dispose() {
    clearInterval(timer)
    audio.onloadedmetadata = audio.onerror = audio.oncanplay = audio.onplay = audio.onpause = audio.onplaying = audio.onended = null
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
    gain.disconnect()
    if (blob) URL.revokeObjectURL(blob)
  } }
}
