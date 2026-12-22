import { PHYSICS } from '../config/defaults.ts'
import type { Frame } from '../shared/protocol.ts'
import { MUSIC_FADE, WIN_DELAY, WIN_SECONDS, victoryClip } from '../shared/soundtrack.ts'
import type { MusicScene } from './music.ts'
import { clipEnvelope, clipMedia, linkPlayer } from './linkAudio.ts'

type Stream = ReturnType<typeof linkPlayer>
type Result = { stream?: Stream; controller: AbortController; at: number; seconds: number; round: number; start?: number; end?: number }

export class OnlineMusic {
  private background?: Stream
  private playlist: string[] = []
  private index = 0
  private failed = new Set<string>()
  private running = false
  private audible = false
  private sudden = false
  private result?: Result
  private pauseTimer?: number
  private ctx: AudioContext
  private output: GainNode
  private fallback: () => void
  private volume: () => number

  constructor(ctx: AudioContext, output: GainNode, fallback: () => void, volume: () => number) {
    this.ctx = ctx
    this.output = output
    this.fallback = fallback
    this.volume = volume
  }

  get custom() { return !!this.background }

  private play(stream: Stream) {
    if (!stream.audio.paused) return
    void stream.audio.play().catch(error => {
      if (error.name !== 'NotAllowedError' && error.name !== 'AbortError') stream.audio.onerror?.(new Event('error'))
    })
  }

  resume() {
    if (!this.running) return
    if (this.background && this.audible && !this.result && this.background.audio.paused) {
      const bg = this.background
      // A delayed network resume must not consume the respawn fade.
      bg.audio.onplaying = () => {
        bg.audio.onplaying = null
        if (this.audible && !this.result) this.ramp(bg, 1, MUSIC_FADE)
      }
      this.play(bg)
    }
    const r = this.result
    if (!r?.stream || this.ctx.currentTime < r.at || !r.stream.audio.paused) return
    const { audio, gain, offset } = r.stream
    if (audio.readyState < 2) {
      audio.preload = 'auto'
      audio.oncanplay = () => this.resume()
      return
    }
    audio.oncanplay = null
    const now = this.ctx.currentTime
    const end = r.at + r.seconds
    if (now >= end) return
    const position = offset + now - r.at
    if (Math.abs(audio.currentTime - position) > .08) audio.currentTime = position
    clipEnvelope(gain.gain, now, end, r.seconds)
    this.play(r.stream)
  }

  private start(frame: Frame) {
    const clip = victoryClip(frame.victory)
    if (!clip) return
    const at = this.ctx.currentTime + frame.phaseLeft - PHYSICS.roundBreak + WIN_DELAY
    const seconds = clip.seconds ?? WIN_SECONDS
    if (at + seconds <= this.ctx.currentTime) return
    const r: Result = { round: frame.round, at, seconds, controller: new AbortController() }
    this.result = r
    // Resolve only the winner's segment. If it arrives late, catch up to
    // the round clock instead of extending the countdown.
    void clipMedia(clip, r.controller.signal).then(media => {
      if (this.result !== r) return
      const stream = r.stream = linkPlayer(this.ctx, this.output, media, this.volume)
      const { audio, offset } = stream
      audio.onerror = () => this.finish()
      audio.onloadedmetadata = () => {
        if (offset + seconds > audio.duration + .1) { this.finish(); return }
        if (offset > 0) audio.currentTime = offset
      }
      audio.onplaying = () => {
        if (audio.currentTime + .1 < offset) this.finish()
      }
      if (media.blob) audio.preload = 'auto'
      this.resume()
    }).catch(() => { if (this.result === r) this.finish() })
    const begin = () => {
      if (this.result !== r) return
      const wait = at - this.ctx.currentTime
      if (wait > 0) r.start = window.setTimeout(begin, Math.max(8, wait * 1000))
      else this.resume()
    }
    begin()
    const wait = at - this.ctx.currentTime
    r.end = window.setTimeout(() => this.finish(), (wait + seconds) * 1000)
    const bg = this.background
    if (!bg || bg.audio.paused) return
    const fade = Math.max(0, wait + MUSIC_FADE - WIN_DELAY)
    this.ramp(bg, 0, fade)
    this.pauseTimer = window.setTimeout(() => bg.audio.pause(), fade * 1000)
  }

  private ramp(stream: Stream, to: number, duration: number) {
    const p = stream.gain.gain
    const now = this.ctx.currentTime, current = p.value
    p.cancelScheduledValues(now)
    p.setValueAtTime(current, now)
    p.linearRampToValueAtTime(to, now + duration)
  }

  private finish() {
    if (!this.result) return
    clearTimeout(this.result.start)
    clearTimeout(this.result.end)
    clearTimeout(this.pauseTimer)
    this.result.controller.abort()
    this.result.stream?.dispose()
    this.result = undefined
    if (this.background && this.audible && !this.background.audio.paused) this.ramp(this.background, 1, MUSIC_FADE)
    this.resume()
  }

  private select(index: number) {
    clearTimeout(this.pauseTimer)
    this.background?.dispose()
    this.background = undefined
    this.index = index
    const url = this.playlist[index]
    if (!url) return
    const bg = this.background = linkPlayer(this.ctx, this.output, { url, offset: 0 }, this.volume)
    bg.audio.loop = this.playlist.length === 1
    bg.gain.gain.value = 0
    bg.audio.onended = () => this.advance(bg)
    bg.audio.onerror = () => {
      if (this.background !== bg) return
      this.failed.add(url)
      this.advance(bg)
    }
  }

  private advance(previous: Stream) {
    if (previous !== this.background) return
    for (let step = 1; step <= this.playlist.length; step++) {
      const next = (this.index + step) % this.playlist.length
      if (this.failed.has(this.playlist[next])) continue
      this.select(next)
      this.resume()
      return
    }
    this.select(-1)
    this.fallback()
  }

  sync(scene: MusicScene, active: boolean, dead: boolean, songs: string[] | string = [], frame?: Frame) {
    this.running = active
    // A sudden-death result fades out Redline. Don't briefly bring the
    // playlist back underneath the victory clip or between those two cues.
    if (scene !== 'break') this.sudden = scene === 'sudden'
    this.audible = active && !dead && !this.sudden
    const urls = typeof songs === 'string' ? [songs] : songs
    if (this.playlist.length !== urls.length || urls.some((url, i) => url !== this.playlist[i])) {
      // Editing the rest of the queue must not restart the current song.
      const kept = urls.indexOf(this.playlist[this.index])
      this.playlist = urls.slice()
      this.failed.clear()
      if (kept >= 0 && this.background) {
        this.index = kept
        this.background.audio.loop = urls.length === 1
      } else this.select(this.index >= 0 && this.index < urls.length ? this.index : 0)
    }
    const bg = this.background
    if (bg && !this.audible) {
      bg.audio.pause()
      bg.audio.onplaying = null
      bg.gain.gain.cancelScheduledValues(this.ctx.currentTime)
      bg.gain.gain.setValueAtTime(0, this.ctx.currentTime)
    }
    // A win may overlap the next round, but never a restart of the same one.
    if (!active || scene === 'lobby' || scene === 'playing' || scene === 'sudden'
      || (frame?.phase === 'countdown' && this.result?.round === frame.round)
      || (scene === 'break' && this.result?.round !== frame?.round)) this.finish()
    if (scene === 'break' && frame && active && !this.result) this.start(frame)
    this.resume()
  }
}
