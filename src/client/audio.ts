import { createCue, type Cue } from './cues.ts'
import type { Art } from './art.ts'
import type { MusicPreferences, Volumes } from './input.ts'
import { FLASH, POWERTRAIN as P, SUDDEN_COUNTDOWN_SECONDS } from '../config/defaults.ts'
import { startPowertrain } from '../shared/powertrain.ts'
import type { Frame, Rider } from '../shared/protocol.ts'
import { OnlineMusic } from './onlineMusic.ts'
import { createExhaust } from './exhaust.ts'
import { createBikeExplosion } from './explosion.ts'
import { createTrailAudio } from './trailAudio.ts'
import { Music, type MusicScene } from './music.ts'
import { siteRoot } from './site.ts'
export class Audio {
  trails?: ReturnType<typeof createTrailAudio>
  private context?: AudioContext
  private master?: GainNode
  private channels?: Record<keyof Volumes, GainNode>
  private active = false
  private dead = false
  private scene: MusicScene = 'lobby'
  private music?: Music
  private online?: OnlineMusic
  private preview = false
  private result?: Frame
  private readonly gridTicks: AudioBufferSourceNode[] = []
  private readonly suddenTicks: AudioBufferSourceNode[] = []
  private suddenEnd?: number
  private idleTimer?: number
  private lastContact = -Infinity
  private lastWarning = -Infinity
  private speed?: GainNode
  private engine?: OscillatorNode
  private exhaust?: ReturnType<typeof createExhaust>
  private coreLevel?: GainNode
  private intake?: AudioBufferSourceNode
  private filter?: BiquadFilterNode
  private intakeFilter?: BiquadFilterNode
  private intakeGain?: GainNode
  private previousId?: string
  private previousShift = 0
  private previousPop = 0
  private popIndex = 0
  private boom?: AudioBuffer
  private flashBang?: AudioBuffer
  private flashRing?: AudioBuffer
  private ringing?: { source: AudioBufferSourceNode; envelope: GainNode }
  private engineBuffer?: AudioBufferSourceNode
  private noiseBuffer?: AudioBuffer
  constructor(private art: Art, private levels: Volumes & MusicPreferences) {}
  mix() {
    if (!this.context || !this.channels) return
    const now = this.context.currentTime
    for (const key of Object.keys(this.channels) as (keyof Volumes)[]) {
      const muted = key === 'volume' && !this.active || key === 'musicVolume' && this.preview
      const value = muted ? 0 : this.levels[key]
      this.channels[key].gain.setTargetAtTime(value, now, .012)
    }
  }
  setActive(active: boolean, scene: MusicScene, dead: boolean, frame?: Frame, editingMusic = false) {
    this.active = active
    this.preview = editingMusic
    this.scene = scene
    this.dead = dead
    this.result = scene === 'break' ? frame : undefined
    const ctx = this.context
    if (!ctx) return
    if (!active || scene !== 'countdown') this.clearGrid()
    if (!active || scene === 'lobby' || scene === 'countdown') this.stopRinging()
    if (!active || scene !== 'playing') this.clearSuddenTicks()
    clearTimeout(this.idleTimer)
    this.mix()
    const musicActive = active && !editingMusic
    const songs = this.levels.backgroundEnabled ? this.levels.background.map(song => song.url) : []
    this.online?.sync(scene, musicActive, dead, songs, this.levels.victoryEnabled ? frame : undefined)
    this.music?.sync(scene, musicActive, dead, this.online?.custom)
    if (scene === 'lobby' || !active) {
      this.trails?.silence()
      this.ride(undefined, false)
    }
    if (active) {
      if (ctx.state !== 'running') void ctx.resume().catch(console.warn)
    } else {
      // Drain any one-shots quietly before parking the continuous engine loops.
      this.idleTimer = window.setTimeout(() => {
        if (!this.active && ctx.state === 'running') void ctx.suspend().catch(console.warn)
      }, 2200)
    }
  }
  resumeIfNeeded() {
    if (!this.context) { void this.unlock().catch(console.warn); return }
    if (this.active && this.context && this.context.state !== 'running') void this.context.resume().catch(console.warn)
    this.music?.resume()
    this.online?.resume()
  }
  async unlock() {
    if (this.context) { this.resumeIfNeeded(); return }
    const Context = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Context) return
    const ctx = this.context = new Context()
    this.master = ctx.createGain()
    this.master.gain.value = 0
    this.master.connect(ctx.destination)
    this.boom = createBikeExplosion(ctx)
    const blastMix = ctx.createWaveShaper()
    // Keep simultaneous blasts below the headroom reserved for driving and UI.
    blastMix.curve = Float32Array.from({ length: 1025 }, (_, i) => .78 * Math.tanh((i / 512 - 1) / .78))
    blastMix.connect(this.master)
    const channel = (destination: AudioNode) => {
      const gain = ctx.createGain()
      gain.connect(destination)
      return gain
    }
    this.channels = { volume: this.master, musicVolume: channel(this.master), motorVolume: channel(this.master), wallVolume: channel(blastMix),
      hitVolume: channel(blastMix), cueVolume: channel(this.master) }
    this.music = new Music(ctx, siteRoot, this.channels.musicVolume)
    this.online = new OnlineMusic(ctx, this.channels.musicVolume, () => {
      this.music?.sync(this.scene, this.active && !this.preview, this.dead)
    }, () => this.active && !this.preview ? this.levels.volume * this.levels.musicVolume : 0)
    this.trails = createTrailAudio(ctx, this.channels.wallVolume)
    this.speed = ctx.createGain()
    this.speed.gain.value = 0
    this.filter = ctx.createBiquadFilter()
    this.filter.type = 'lowpass'
    this.filter.frequency.value = 190
    this.coreLevel = ctx.createGain()
    this.filter.connect(this.coreLevel).connect(this.speed).connect(this.channels.motorVolume)
    this.engine = ctx.createOscillator()
    this.engine.frequency.value = P.idle / 120
    // Emphasize crank speed and its third harmonic, leaving room above the motor.
    const harmonics = new Float32Array([0, .12, 1, .13, .17, .15, .68, .12, .18, .08, .14, .07, .10, .05, .06, .04, .05])
    this.engine.setPeriodicWave(ctx.createPeriodicWave(new Float32Array(harmonics.length), harmonics))
    this.engine.connect(this.filter)
    const air = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate)
    const airSamples = air.getChannelData(0)
    for (let i = 0; i < airSamples.length; i++) airSamples[i] = Math.random() * 2 - 1
    this.intake = ctx.createBufferSource()
    this.intake.buffer = air
    this.intake.loop = true
    // Slow fluctuations in combustion pressure break up sustained notes at full load.
    const flutter = ctx.createBiquadFilter()
    flutter.type = 'lowpass'
    flutter.frequency.value = 42
    const variation = ctx.createGain()
    variation.gain.value = 1650
    this.intake.connect(flutter).connect(variation).connect(this.engine.detune)
    this.exhaust = createExhaust(ctx, this.speed, variation)
    this.intakeFilter = ctx.createBiquadFilter()
    this.intakeFilter.type = 'bandpass'
    this.intakeFilter.Q.value = .85
    this.intakeGain = ctx.createGain()
    this.intakeGain.gain.value = 0
    this.intake.connect(this.intakeFilter).connect(this.intakeGain).connect(this.speed)
    this.engine.start()
    this.intake.start()
    this.setActive(this.active, this.scene, this.dead, this.result, this.preview)
    await ctx.resume()
    this.noiseBuffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * .7), ctx.sampleRate)
    const samples = this.noiseBuffer.getChannelData(0)
    for (let i = 0; i < samples.length; i++) samples[i] = (Math.random() * 2 - 1) * (1 - i / samples.length) ** 4
    const load = async (url: string) => ctx.decodeAudioData(await (await fetch(url)).arrayBuffer())
    void load(new URL('art/audio/flash-bang.mp3', siteRoot).href).then(buffer => { this.flashBang = buffer }).catch(console.warn)
    void load(new URL('art/audio/flash-ring.mp3', siteRoot).href).then(buffer => { this.flashRing = buffer }).catch(console.warn)
    if (this.art.explosion.sound) void load(this.art.explosion.sound).then(buffer => { this.boom = buffer }).catch(console.warn)
    if (this.art.engineAudio) void load(this.art.engineAudio).then(buffer => {
      if (!this.speed) return
      const source = this.engineBuffer = ctx.createBufferSource()
      source.buffer = buffer
      source.loop = true
      source.connect(this.speed)
      source.start()
      this.engine?.stop()
      this.exhaust?.mute()
      this.exhaust = undefined
      this.intake?.stop()
    }).catch(console.warn)
  }
  ride(rider: Rider | undefined, active: boolean) {
    const ctx = this.context
    if (!ctx || !this.master || !this.speed || !this.engine || !this.filter
      || !this.intake || !this.intakeFilter || !this.intakeGain) return
    const now = ctx.currentTime
    if (!this.active || !active || !rider) {
      this.speed.gain.setTargetAtTime(0, now, .055)
      this.previousId = undefined
      return
    }
    const motor = rider.powertrain ?? startPowertrain(rider.speed)
    const revs = Math.min(1, Math.max(0, (motor.rpm - P.idle) / (P.redline - P.idle)))
    const shiftCut = Math.max(0, motor.shift) / P.upshiftTime
    const drive = motor.load * (1 - .90 * shiftCut ** .45)
    const overrun = (1 - motor.load) * revs
    const blip = Math.max(0, -motor.shift) / P.downshiftTime
    this.speed.gain.setTargetAtTime(.066 + drive * .083 + revs * .034 + overrun * .031 + blip * .035, now, motor.shift ? .018 : .055)
    this.engine.frequency.setTargetAtTime(motor.rpm / 120, now, motor.shift ? .015 : .027)
    this.filter.frequency.setTargetAtTime(190 + revs * 280 + drive * (90 + 1700 * revs ** 1.6), now, .04)
    this.coreLevel?.gain.setTargetAtTime(.44 + .12 * drive - .11 * revs - .16 * overrun, now, .04)
    this.exhaust?.tune(motor.rpm, revs, drive, now)
    this.intakeFilter.frequency.setTargetAtTime(380 + 720 * revs, now, .042)
    this.intakeGain.gain.setTargetAtTime(.02 + revs ** 1.4 * (.14 + drive * .57 + overrun * .22 + blip * .16), now, .04)
    this.engineBuffer?.playbackRate.setTargetAtTime(.58 + revs * 1.17, now, .035)
    if (this.previousId === rider.id && this.levels.volume && this.levels.motorVolume && ctx.state === 'running') {
      if (motor.backfire > this.previousPop + .025) this.transient(true, motor.shift < 0)
      if (motor.shift && Math.sign(motor.shift) !== Math.sign(this.previousShift)) this.transient(false, motor.shift < 0)
    }
    this.previousId = rider.id
    this.previousPop = motor.backfire
    this.previousShift = motor.shift
  }
  private transient(pop: boolean, down: boolean) {
    const ctx = this.context!
    if (!this.noiseBuffer || !this.channels) return
    const now = ctx.currentTime
    const popTone = pop ? ([1, .75, 1.24, .88][this.popIndex++ % 4]) : 1
    const duration = pop ? .105 / Math.sqrt(popTone) : down ? .067 : .043
    const envelope = ctx.createGain()
    envelope.gain.setValueAtTime(.001, now)
    envelope.gain.exponentialRampToValueAtTime(pop ? .27 : .105, now + .002)
    envelope.gain.exponentialRampToValueAtTime(pop ? .105 : .033, now + .012)
    envelope.gain.exponentialRampToValueAtTime(.001, now + duration)
    envelope.connect(this.channels.motorVolume)
    const grit = ctx.createBufferSource()
    grit.buffer = this.noiseBuffer
    const filter = ctx.createBiquadFilter()
    filter.type = 'bandpass'
    filter.Q.value = pop ? .75 : 1.1
    filter.frequency.setValueAtTime(pop ? 1030 * popTone : down ? 1250 : 2350, now)
    filter.frequency.exponentialRampToValueAtTime(pop ? 210 * popTone : 410, now + duration * .55)
    grit.connect(filter).connect(envelope)
    grit.start(now, Math.random() * .045, duration)
    const thump = ctx.createOscillator()
    thump.type = 'triangle'
    thump.frequency.setValueAtTime(pop ? 240 * popTone : down ? 95 : 160, now)
    thump.frequency.exponentialRampToValueAtTime(pop ? 58 * popTone : down ? 150 : 65, now + duration * .58)
    const body = ctx.createGain()
    body.gain.value = pop ? .81 : .51
    thump.connect(body).connect(envelope)
    thump.start(now)
    thump.stop(now + duration)
    thump.onended = () => { envelope.disconnect(); filter.disconnect() }
  }
  detonate() {
    const ctx = this.context
    if (!this.active || ctx?.state !== 'running' || !this.channels || !this.flashBang) return
    const source = ctx.createBufferSource()
    source.buffer = this.flashBang
    source.connect(this.channels.hitVolume)
    source.start()
  }
  stopRinging() {
    if (!this.ringing) return
    const { source, envelope } = this.ringing
    // Avoid cutting through a waveform peak on a second detonation.
    const now = source.context.currentTime
    const level = envelope.gain.value
    envelope.gain.cancelScheduledValues(now)
    envelope.gain.setValueAtTime(level, now)
    envelope.gain.linearRampToValueAtTime(0, now + .015)
    source.stop(now + .015)
    this.ringing = undefined
  }
  ring(elapsed: number) {
    const ctx = this.context
    const duration = FLASH.hold + FLASH.fade
    if (this.ringing || !this.active || ctx?.state !== 'running' || !this.channels || !this.flashRing || elapsed >= duration) return
    const source = ctx.createBufferSource()
    source.buffer = this.flashRing
    const rate = source.playbackRate.value = this.flashRing.duration / duration
    const envelope = ctx.createGain()
    this.ringing = { source, envelope }
    const now = ctx.currentTime
    envelope.gain.setValueAtTime(.27 * Math.min(1, (duration - elapsed) / FLASH.fade), now)
    if (elapsed < FLASH.hold) envelope.gain.setValueAtTime(.27, now + FLASH.hold - elapsed)
    envelope.gain.linearRampToValueAtTime(0, now + duration - elapsed)
    source.connect(envelope).connect(this.channels.cueVolume)
    source.onended = () => envelope.disconnect()
    source.start(now, elapsed * rate)
  }
  private readonly cues = new Map<Cue, AudioBuffer>()
  cue(name: Cue, delay = 0, strength = 1) {
    const ctx = this.context
    const channel = name === 'contact' || name === 'landing' ? 'hitVolume' : 'cueVolume'
    if (!this.active || !ctx || ctx.state !== 'running' || !this.channels || !this.levels.volume || !this.levels[channel]) return
    let buffer = this.cues.get(name)
    if (!buffer) {
      buffer = createCue(ctx, name)
      this.cues.set(name, buffer)
    }
    const source = ctx.createBufferSource()
    source.buffer = buffer
    if (strength < 1) {
      const gain = ctx.createGain()
      gain.gain.value = strength
      source.connect(gain).connect(this.channels[channel])
      source.onended = () => gain.disconnect()
    } else source.connect(this.channels[channel])
    source.start(ctx.currentTime + delay)
    return source
  }
  clearGrid() {
    for (const tick of this.gridTicks) tick.stop()
    this.gridTicks.length = 0
  }
  scheduleGrid(remaining: number) {
    if (this.gridTicks.length || !this.active || this.context?.state !== 'running') return
    // Keep the three cues a second apart even if the first race render
    // temporarily stalls the main thread. Skip elapsed cues after a pause.
    for (const [digit, name] of [[3, 'three'], [2, 'two'], [1, 'one']] as const) {
      if (remaining < digit - .05) continue
      const tick = this.cue(name, Math.max(0, remaining - digit))
      if (tick) this.gridTicks.push(tick)
    }
  }
  private clearSuddenTicks() {
    for (const tick of this.suddenTicks) tick.stop()
    this.suddenTicks.length = 0
    this.suddenEnd = undefined
  }
  scheduleSuddenCountdown(remaining: number, starting: boolean) {
    if (!this.active || remaining > 10 || remaining <= 0 || this.context?.state !== 'running') return
    const now = this.context.currentTime
    const end = now + remaining
    // The first snapshot can be queued behind a slow GO frame. Correct the
    // estimate while both tracks and all five beeps are still pending.
    if (this.suddenEnd === undefined || (remaining > SUDDEN_COUNTDOWN_SECONDS
      && this.suddenEnd - now > SUDDEN_COUNTDOWN_SECONDS && Math.abs(end - this.suddenEnd) > .08)) {
      this.clearSuddenTicks()
      this.suddenEnd = end
      this.music?.scheduleSudden(end)
    }
    if (this.suddenTicks.length) return
    // Skip elapsed digits when joining late or re-enabling cues.
    remaining = this.suddenEnd - now
    const first = starting ? Math.ceil(remaining - 1e-9) : Math.floor(remaining + 1e-9)
    for (let digit = Math.min(SUDDEN_COUNTDOWN_SECONDS, first); digit >= 1; digit--) {
      const tick = this.cue('suddenTick', Math.max(0, remaining - digit))
      if (!tick) break
      this.suddenTicks.push(tick)
    }
  }
  feedback(before: Rider, rider: Rider, dt: number, usedSkill: boolean) {
    if (!this.active || !this.context || !before.alive || !rider.alive || before.protectedUntil !== rider.protectedUntil) return
    const now = this.context.currentTime
    if (!before.out && rider.out && now - this.lastWarning > 1) {
      this.lastWarning = now
      this.cue('outside')
    }
    if (usedSkill || dt <= 0 || dt > .08 || now - this.lastContact < .13) return
    const landing = !before.grounded && rider.grounded
    // Use confirmed velocity, discounting ordinary acceleration and steering
    // between packets. A prediction correction is not an impact.
    const impulse = landing ? -before.vy : Math.hypot(rider.vx - before.vx, rider.vz - before.vz) - 55 * dt
    if (impulse < (landing ? 2.5 : 4)) return
    this.lastContact = now
    this.cue(landing ? 'landing' : 'contact', 0, Math.min(1, .19 + impulse / (landing ? 15 : 32)))
  }
  explode(local: boolean, distance = 0, victim?: string) {
    if (!this.active || !this.context || !this.channels || !this.boom) return
    const ctx = this.context
    const gain = ctx.createGain()
    gain.gain.value = local ? .62 : .32 / (1 + distance / 36)
    gain.connect(this.channels.hitVolume)
    const source = ctx.createBufferSource()
    source.buffer = this.boom
    source.playbackRate.value = .94 + Math.random() * .12
    source.connect(gain)
    // Schedule both transients on the same sample, including on slow frames.
    const at = ctx.currentTime + 128 / ctx.sampleRate
    if (victim !== undefined) this.trails?.onExplosion(victim, local, at)
    source.start(at)
    source.onended = () => gain.disconnect()
  }
}

