import { SUDDEN_COUNTDOWN_SECONDS } from '../config/defaults.ts'
import type { Frame } from '../shared/protocol.ts'

export type MusicScene = 'lobby' | 'sudden' | Frame['phase']

export function musicScene(menu: boolean, frame?: Pick<Frame, 'phase' | 'suddenDeath'>): MusicScene {
  if (menu) return 'lobby'
  if (frame?.phase === 'playing' && frame.suddenDeath) return 'sudden'
  return frame?.phase ?? 'countdown'
}

const files = { lobby: 'strings', playing: 'horse-rap', death: 'deathcam' }
const bpm = { lobby: 130, playing: 131, sudden: 140 }
const drumFillBpm = 131
const fadeIn = { lobby: 2, playing: 1.5, respawn: 1.5 }
const suddenDownbeat = .5 // Position of the first downbeat in the loop file.
const crossfadeSeconds = .18
const roundFadeOut = 1.5
type Track = keyof typeof files
type Voice = { audio: HTMLAudioElement; gain: GainNode; stop?: number }

// Stream the long tracks. Only the shorter sudden-death loop needs a
// sample-accurate start on the same Web Audio clock as the countdown.
export class Music {
  private ctx: AudioContext
  private root: URL
  private music: GainNode
  private cues: GainNode
  private voices = new Map<Track, Voice>()
  private current?: Voice
  private death?: Voice
  private active = false
  private dead = false
  private riderLevel: GainNode
  private raceLevel: GainNode
  private suddenBuffer?: Promise<AudioBuffer>
  private suddenStart?: number
  private suddenOffset = 0
  private suddenLoop?: { source: AudioBufferSourceNode; gain: GainNode }
  private fills?: AudioBuffer
  private fillTimer?: number
  private fill?: AudioBufferSourceNode
  private lastFillAt = -Infinity

  constructor(ctx: AudioContext, root: URL, music: GainNode, cues: GainNode) {
    this.ctx = ctx
    this.root = root
    this.music = music
    this.cues = cues
    // Death and respawn affect both race tracks without changing the volume
    // slider, the countdown crossfade or the playback positions.
    this.riderLevel = ctx.createGain()
    this.riderLevel.connect(music)
    this.raceLevel = ctx.createGain()
    this.raceLevel.connect(this.riderLevel)
    // Optional two-beat phrases. The main tracks never wait for this bank.
    void fetch(new URL('art/audio/fills.mp3', root))
      .then(response => response.arrayBuffer()).then(bytes => ctx.decodeAudioData(bytes))
      .then(buffer => { this.fills = buffer }).catch(console.warn)
  }

  private vary(scene: 'lobby' | 'playing' | 'sudden') {
    if (!this.fills || this.ctx.state !== 'running') return
    const voice = scene === 'sudden' ? this.suddenLoop : this.current
    if (!voice || ('audio' in voice && (voice.audio.paused || voice.audio.readyState < 3))) return
    const now = this.ctx.currentTime
    const position = 'audio' in voice ? voice.audio.currentTime : now - this.suddenStart!
    const beat = 60 / bpm[scene]
    // Last two beats every four bars. Redline already has rolls in bars 4/8,
    // so answer in bars 2/6 instead. Re-read the playback clock on every poll.
    const first = scene === 'sudden' ? 6 : 14
    const phrase = Math.ceil((position / beat - first) / 16)
    const delay = (first + phrase * 16) * beat - position
    const when = now + delay
    if (delay < .035 || delay > .4 || when - this.lastFillAt < 1) return
    if (scene === 'playing' && this.suddenStart !== undefined
      && when + 2 * beat >= this.suddenStart - SUDDEN_COUNTDOWN_SECONDS) return
    this.lastFillAt = when
    // One-second slots: glass keys, two chord-matched pulse sets, then drums.
    const bank = scene === 'lobby' ? 0 : scene === 'sudden' ? 9 : phrase % 2 ? 6 : 3
    const choice = Math.floor(Math.random() * 5)
    if (choice >= 3) return
    const fill = this.ctx.createBufferSource()
    fill.buffer = this.fills
    // The shared bank still contains the original 131 BPM drum phrases.
    if (scene === 'sudden') fill.playbackRate.value = bpm.sudden / drumFillBpm
    fill.connect(voice.gain)
    fill.start(when, bank + choice + .025, .94)
    this.fill = fill
  }

  private voice(track: Track) {
    const existing = this.voices.get(track)
    if (existing) return existing
    const audio = new window.Audio()
    audio.loop = track !== 'death'
    audio.preload = 'auto'
    audio.src = new URL('art/audio/' + files[track] + '.mp3', this.root).href
    const gain = this.ctx.createGain()
    gain.gain.value = 0
    const bus = track === 'playing' ? this.raceLevel : track === 'death' ? this.cues : this.music
    this.ctx.createMediaElementSource(audio).connect(gain).connect(bus)
    const voice = { audio, gain }
    if (!audio.loop) {
      audio.onended = audio.onerror = () => { this.death = undefined }
    }
    this.voices.set(track, voice)
    return voice
  }

  private fadeOut(voice: Voice, duration = 0) {
    clearTimeout(voice.stop)
    voice.audio.onplaying = null
    this.release(voice.gain.gain, duration)
    voice.stop = window.setTimeout(() => voice.audio.pause(), duration ? duration * 1000 + 50 : 200)
  }

  private hold(level: AudioParam) {
    const now = this.ctx.currentTime
    const value = level.value
    level.cancelScheduledValues(now)
    level.setValueAtTime(value, now)
    return now
  }

  private release(level: AudioParam, duration: number) {
    const now = this.hold(level)
    if (duration) level.linearRampToValueAtTime(0, now + duration)
    else level.setTargetAtTime(0, now, .035)
  }

  private start(voice: Voice, duration?: number) {
    clearTimeout(voice.stop)
    voice.audio.currentTime = 0
    const level = voice.gain.gain
    level.cancelScheduledValues(this.ctx.currentTime)
    level.setValueAtTime(0, this.ctx.currentTime)
    // A slow initial load or a blocked play() must not consume the fade.
    if (duration) voice.audio.onplaying = () => {
      voice.audio.onplaying = null
      const now = this.ctx.currentTime
      level.setValueAtTime(0, now)
      level.linearRampToValueAtTime(1, now + duration)
    }
  }

  scheduleSudden(end: number) {
    if (!this.active) return
    if (this.suddenStart !== undefined) this.stopSudden(false)
    this.queueSudden(end)
  }

  private crossfade(race: Voice, incoming: AudioParam, when: number, source: AudioBufferSourceNode) {
    // Paired sine/cosine gains keep the combined power steady. Short ramps
    // let a pause or a round end cancel the transition at any point.
    const outgoing = this.raceLevel.gain
    outgoing.setValueAtTime(1, when)
    incoming.setValueAtTime(0, when)
    const steps = 16
    for (let i = 1; i <= steps; i++) {
      const angle = i / steps * Math.PI / 2
      const time = when + i / steps * crossfadeSeconds
      outgoing.linearRampToValueAtTime(i === steps ? 0 : Math.cos(angle), time)
      incoming.linearRampToValueAtTime(Math.sin(angle), time)
    }
    // Only retire the stream once the audio clock has finished the handoff.
    const retire = () => {
      if (this.suddenLoop?.source !== source || this.current !== race) return
      const left = when + crossfadeSeconds - this.ctx.currentTime
      if (left > 0) {
        race.stop = window.setTimeout(retire, left * 1000 + 50)
        return
      }
      race.audio.pause()
      this.current = undefined
    }
    retire()
  }

  private queueSudden(start: number) {
    this.suddenStart = start
    this.suddenBuffer ??= fetch(new URL('art/audio/final-radius.mp3', this.root))
      .then(response => response.arrayBuffer()).then(bytes => this.ctx.decodeAudioData(bytes))
    void this.suddenBuffer.then(buffer => {
      if (this.suddenStart !== start || this.suddenLoop) return
      const source = this.ctx.createBufferSource()
      source.buffer = buffer
      source.loop = true
      const gain = this.ctx.createGain()
      source.connect(gain).connect(this.riderLevel)
      const when = Math.max(start, this.ctx.currentTime)
      source.start(when, (suddenDownbeat + (when - start)) % buffer.duration)
      this.suddenLoop = { source, gain }
      const race = this.voices.get('playing')
      if (race && race === this.current) this.crossfade(race, gain.gain, when, source)
    }).catch(error => {
      this.suddenBuffer = undefined
      console.warn(error)
    })
  }

  private stopSudden(paused: boolean, duration = 0) {
    const now = this.ctx.currentTime
    const pending = this.suddenStart !== undefined && this.suddenStart >= now
    if (!paused) this.suddenOffset = 0
    else if (this.suddenStart !== undefined) this.suddenOffset = Math.max(0, now - this.suddenStart)
    this.suddenStart = undefined
    if (!this.suddenLoop) return
    const { source, gain } = this.suddenLoop
    const race = this.voices.get('playing')
    if (race && race === this.current) {
      clearTimeout(race.stop)
      this.raceLevel.gain.cancelScheduledValues(now)
      this.raceLevel.gain.setValueAtTime(1, now)
    }
    if (!pending) this.release(gain.gain, duration)
    source.stop(pending ? now : now + (duration || .2))
    source.onended = () => gain.disconnect()
    this.suddenLoop = undefined
  }

  // A mobile browser may block play until the next user gesture.
  resume() {
    if (!this.active) return
    for (const voice of [this.current, this.death]) {
      if (!voice?.audio.paused || voice.audio.error) continue
      void voice.audio.play().catch(error => {
        if (error.name === 'AbortError') return
        if (voice === this.death) this.stopDeath()
        if (error.name !== 'NotAllowedError') console.warn(error)
      })
    }
  }

  sync(scene: MusicScene, active: boolean, dead = false) {
    this.active = active
    const endFade = scene === 'break' && !dead ? roundFadeOut : 0
    const level = this.riderLevel.gain
    if (endFade) {
      // Freeze the mix if the round ends during respawn or the countdown.
      this.hold(level)
      this.hold(this.raceLevel.gain)
    } else if (!dead && scene !== 'playing' && scene !== 'sudden') {
      level.cancelScheduledValues(this.ctx.currentTime)
      level.setValueAtTime(1, this.ctx.currentTime)
    } else if (dead !== this.dead) {
      const now = this.hold(level)
      level.linearRampToValueAtTime(dead ? 0 : 1, now + (dead ? .025 : fadeIn.respawn))
    }
    this.dead = dead
    // Keep Overdrive playing through zero, even if Redline is still decoding.
    let next = scene === 'lobby' || scene === 'playing' ? this.voice(scene) : undefined
    if (active && scene === 'sudden' && this.current === this.voices.get('playing')) next = this.current
    if (next !== this.current) {
      if (this.current) this.fadeOut(this.current, endFade)
      this.current = next
      if (scene === 'playing') {
        this.raceLevel.gain.cancelScheduledValues(this.ctx.currentTime)
        this.raceLevel.gain.setValueAtTime(1, this.ctx.currentTime)
      }
      if (next) this.start(next, scene === 'lobby' ? fadeIn.lobby : fadeIn.playing)
    }
    if (!active || (scene !== 'playing' && scene !== 'sudden')) {
      this.stopSudden(scene === 'sudden', endFade)
    } else if (scene === 'sudden' && (this.suddenStart === undefined || !this.suddenBuffer)) {
      // Joining an ongoing sudden death, or resuming after a pause.
      this.queueSudden(this.ctx.currentTime - this.suddenOffset)
    }
    window.clearInterval(this.fillTimer)
    if (active && !dead && (scene === 'lobby' || scene === 'playing' || scene === 'sudden')) {
      this.fillTimer = window.setInterval(() => this.vary(scene), 250)
    } else if (!active || dead) {
      this.fill?.stop(this.ctx.currentTime + .05)
    }
    if (!active) {
      next?.audio.pause()
      this.death?.audio.pause()
      return
    }
    this.resume()
    if (scene === 'countdown') this.voice('playing')
    if (scene === 'countdown' || scene === 'playing' || scene === 'sudden') this.voice('death')
  }

  eliminated() {
    if (!this.active) return
    const voice = this.voice('death')
    if (voice.audio.error) return
    this.death = voice
    this.start(voice)
    voice.gain.gain.setTargetAtTime(.77, this.ctx.currentTime, .02)
    this.resume()
  }

  stopDeath() {
    if (!this.death) return
    this.fadeOut(this.death)
    this.death = undefined
  }
}
