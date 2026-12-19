import { createCue, type Cue } from './cues.ts'
import type { Art } from './art.ts'
import { POWERTRAIN as P } from '../config/defaults.ts'
import { startPowertrain } from '../shared/powertrain.ts'
import type { Rider } from '../shared/protocol.ts'
import { createExhaust } from './exhaust.ts'
import { createBikeExplosion } from './explosion.ts'
import { createTrailAudio } from './trailAudio.ts'
export class Audio {
  trails?: ReturnType<typeof createTrailAudio>
  private context?: AudioContext
  private master?: GainNode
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
  private blastMix?: WaveShaperNode
  private engineBuffer?: AudioBufferSourceNode
  private noiseBuffer?: AudioBuffer
  constructor(private art: Art) {}
  async unlock() {
    if (this.context) { await this.context.resume(); return }
    const Context = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Context) return
    const ctx = this.context = new Context()
    this.master = ctx.createGain()
    this.master.connect(ctx.destination)
    this.boom = createBikeExplosion(ctx)
    this.blastMix = ctx.createWaveShaper()
    // Keep simultaneous blasts below the headroom reserved for driving and UI.
    this.blastMix.curve = Float32Array.from({ length: 1025 }, (_, i) => .78 * Math.tanh((i / 512 - 1) / .78))
    this.blastMix.connect(this.master)
    this.trails = createTrailAudio(ctx, this.blastMix)
    this.speed = ctx.createGain()
    this.speed.gain.value = 0
    this.filter = ctx.createBiquadFilter()
    this.filter.type = 'lowpass'
    this.filter.frequency.value = 190
    this.coreLevel = ctx.createGain()
    this.filter.connect(this.coreLevel).connect(this.speed).connect(this.master)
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
    await ctx.resume()
    this.noiseBuffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * .7), ctx.sampleRate)
    const samples = this.noiseBuffer.getChannelData(0)
    for (let i = 0; i < samples.length; i++) samples[i] = (Math.random() * 2 - 1) * (1 - i / samples.length) ** 4
    const load = async (url: string) => ctx.decodeAudioData(await (await fetch(url)).arrayBuffer())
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
  ride(rider: Rider | undefined, active: boolean, volume: number) {
    const ctx = this.context
    if (!ctx || !this.master || !this.speed || !this.engine || !this.filter
      || !this.intake || !this.intakeFilter || !this.intakeGain) return
    const now = ctx.currentTime
    this.master.gain.setTargetAtTime(volume, now, .05)
    if (!active || !rider) {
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
    if (this.previousId === rider.id && volume > 0 && ctx.state === 'running') {
      if (motor.backfire > this.previousPop + .025) this.transient(true, motor.shift < 0)
      if (motor.shift && Math.sign(motor.shift) !== Math.sign(this.previousShift)) this.transient(false, motor.shift < 0)
    }
    this.previousId = rider.id
    this.previousPop = motor.backfire
    this.previousShift = motor.shift
  }
  private transient(pop: boolean, down: boolean) {
    const ctx = this.context!
    if (!this.noiseBuffer || !this.master) return
    const now = ctx.currentTime
    const popTone = pop ? ([1, .75, 1.24, .88][this.popIndex++ % 4]) : 1
    const duration = pop ? .105 / Math.sqrt(popTone) : down ? .067 : .043
    const envelope = ctx.createGain()
    envelope.gain.setValueAtTime(.001, now)
    envelope.gain.exponentialRampToValueAtTime(pop ? .27 : .105, now + .002)
    envelope.gain.exponentialRampToValueAtTime(pop ? .105 : .033, now + .012)
    envelope.gain.exponentialRampToValueAtTime(.001, now + duration)
    envelope.connect(this.master)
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
  private readonly cues = new Map<Cue, AudioBuffer>()
  cue(name: Cue, volume: number, delay = 0) {
    const ctx = this.context
    if (!ctx || ctx.state !== 'running' || !this.master || volume <= 0) return
    let buffer = this.cues.get(name)
    if (!buffer) {
      buffer = createCue(ctx, name)
      this.cues.set(name, buffer)
    }
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(this.master)
    this.master.gain.setTargetAtTime(volume, ctx.currentTime, .01)
    source.start(ctx.currentTime + delay)
  }
  explode(local: boolean, distance = 0, victim?: string) {
    if (!this.context || !this.blastMix || !this.boom) return
    const ctx = this.context
    const gain = ctx.createGain()
    gain.gain.value = local ? .62 : .32 / (1 + distance / 36)
    gain.connect(this.blastMix)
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

