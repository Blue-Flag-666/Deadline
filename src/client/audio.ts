import type { Art } from './art.ts'
import { POWERTRAIN as P } from '../config/defaults.ts'
import { startPowertrain } from '../shared/powertrain.ts'
import type { Rider } from '../shared/protocol.ts'
import { createExhaust } from './exhaust.ts'
export class Audio {
  private context?: AudioContext
  private master?: GainNode
  private speed?: GainNode
  private engine?: OscillatorNode
  private undertone?: OscillatorNode
  private exhaust?: ReturnType<typeof createExhaust>
  private coreLevel?: GainNode
  private intake?: OscillatorNode
  private filter?: BiquadFilterNode
  private intakeFilter?: BiquadFilterNode
  private intakeGain?: GainNode
  private previousId?: string
  private previousShift = 0
  private previousPop = 0
  private popIndex = 0
  private boom?: AudioBuffer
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
    this.speed = ctx.createGain()
    this.speed.gain.value = 0
    this.filter = ctx.createBiquadFilter()
    this.filter.type = 'lowpass'
    this.filter.frequency.value = 190
    this.coreLevel = ctx.createGain()
    this.filter.connect(this.coreLevel).connect(this.speed).connect(this.master)
    this.engine = ctx.createOscillator()
    // Separate the rotating engine's harmonics from the pressure pulses in the exhaust.
    this.engine.setPeriodicWave(ctx.createPeriodicWave(new Float32Array(10),
      new Float32Array([0, .29, 1, .56, .34, .15, .12, .05, .025, .012])))
    this.undertone = ctx.createOscillator()
    this.undertone.type = 'triangle'
    this.engine.connect(this.filter)
    const undertoneLevel = ctx.createGain()
    undertoneLevel.gain.value = .36
    this.undertone.connect(undertoneLevel).connect(this.filter)
    this.exhaust = createExhaust(ctx, this.speed)
    this.intake = ctx.createOscillator()
    this.intake.type = 'triangle'
    this.intakeFilter = ctx.createBiquadFilter()
    this.intakeFilter.type = 'bandpass'
    this.intakeFilter.Q.value = .66
    this.intakeGain = ctx.createGain()
    this.intakeGain.gain.value = 0
    this.intake.connect(this.intakeFilter).connect(this.intakeGain).connect(this.speed)
    this.engine.start()
    this.undertone.start()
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
      this.engine?.disconnect()
      this.undertone?.disconnect()
      this.exhaust?.mute()
      this.exhaust = undefined
      this.intake?.disconnect()
    }).catch(console.warn)
  }
  ride(rider: Rider | undefined, active: boolean, volume: number) {
    const ctx = this.context
    if (!ctx || !this.master || !this.speed || !this.engine || !this.undertone || !this.filter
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
    const shaft = motor.rpm / 40
    const drive = motor.shift > 0 ? .27 : motor.load
    const overrun = (1 - drive) * revs
    this.speed.gain.setTargetAtTime(.052 + drive * .085 + revs * .027 + overrun * .014, now, motor.shift ? .022 : .06)
    this.engine.frequency.setTargetAtTime(shaft, now, .024)
    this.undertone.frequency.setTargetAtTime(shaft * .99, now, .032)
    this.filter.frequency.setTargetAtTime(205 + revs * 410 + drive * (115 + 790 * revs ** 1.4), now, .042)
    this.coreLevel?.gain.setTargetAtTime(.58 + .27 * drive + .29 * revs, now, .04)
    this.exhaust?.tune(motor.rpm, revs, drive, now)
    this.intake.frequency.setTargetAtTime(shaft * 2.44, now, .028)
    this.intakeFilter.frequency.setTargetAtTime(425 + 1010 * revs, now, .042)
    this.intakeGain.gain.setTargetAtTime(revs ** 1.75 * (.033 + drive * .30), now, .04)
    this.engineBuffer?.playbackRate.setTargetAtTime(.58 + revs * 1.17, now, .035)
    if (this.previousId === rider.id && volume > 0 && ctx.state === 'running') {
      if (motor.backfire > this.previousPop + .025) this.transient(true, motor.shift < 0)
      else if (motor.shift && Math.sign(motor.shift) !== Math.sign(this.previousShift)) this.transient(false, motor.shift < 0)
    }
    this.previousId = rider.id
    this.previousPop = motor.backfire
    this.previousShift = motor.shift
  }
  private transient(pop: boolean, down: boolean) {
    const ctx = this.context!
    if (!this.noiseBuffer || !this.master) return
    const now = ctx.currentTime
    const popTone = pop ? ([1, .88, 1.14, .95][this.popIndex++ % 4]) : 1
    const duration = pop ? .12 / Math.sqrt(popTone) : .055
    const envelope = ctx.createGain()
    envelope.gain.setValueAtTime(.001, now)
    envelope.gain.exponentialRampToValueAtTime(pop ? .32 : .13, now + .004)
    envelope.gain.exponentialRampToValueAtTime(.001, now + duration)
    envelope.connect(this.master)
    const grit = ctx.createBufferSource()
    grit.buffer = this.noiseBuffer
    const filter = ctx.createBiquadFilter()
    filter.type = pop ? 'bandpass' : 'lowpass'
    filter.Q.value = pop ? .68 : 0
    filter.frequency.setValueAtTime(pop ? 570 * popTone : 680, now)
    filter.frequency.exponentialRampToValueAtTime(pop ? 155 * popTone : 180, now + duration)
    grit.connect(filter).connect(envelope)
    grit.start(now, 0, duration)
    const thump = ctx.createOscillator()
    thump.type = 'triangle'
    thump.frequency.setValueAtTime(pop ? 110 * popTone : down ? 84 : 63, now)
    thump.frequency.exponentialRampToValueAtTime(pop ? 47 * popTone : down ? 126 : 42, now + duration)
    thump.connect(envelope)
    thump.start(now)
    thump.stop(now + duration)
    thump.onended = () => { envelope.disconnect(); filter.disconnect() }
  }
  countdown(go: boolean, volume: number) {
    this.chime(go ? [740, 988] : [560], go ? .125 : .09, volume)
  }
  skillPickup(volume: number) {
    this.chime([880, 1175, 1568], .13, volume, .16)
  }
  private chime(frequencies: number[], duration: number, volume: number, level = .22) {
    const ctx = this.context
    const master = this.master
    if (!ctx || ctx.state !== 'running' || !master || volume <= 0) return
    const now = ctx.currentTime
    master.gain.setTargetAtTime(volume, now, .01)
    frequencies.forEach((frequency, i) => {
      const start = now + i * .085
      const tone = ctx.createOscillator()
      const envelope = ctx.createGain()
      tone.type = 'triangle'
      tone.frequency.value = frequency
      envelope.gain.setValueAtTime(.001, start)
      envelope.gain.exponentialRampToValueAtTime(level, start + .009)
      envelope.gain.exponentialRampToValueAtTime(.001, start + duration)
      tone.connect(envelope).connect(master)
      tone.start(start)
      tone.stop(start + duration)
      tone.onended = () => envelope.disconnect()
    })
  }
  explode(local: boolean) {
    if (!this.context || !this.master || !this.noiseBuffer) return
    const ctx = this.context
    const gain = ctx.createGain()
    gain.gain.value = local ? .46 : .20
    gain.connect(this.master)
    const source = ctx.createBufferSource()
    source.buffer = this.boom ?? this.noiseBuffer
    if (this.boom) source.connect(gain)
    else {
      const filter = ctx.createBiquadFilter()
      filter.type = 'lowpass'
      filter.frequency.setValueAtTime(1150, ctx.currentTime)
      filter.frequency.exponentialRampToValueAtTime(70, ctx.currentTime + .36)
      source.connect(filter).connect(gain)
      const bass = ctx.createOscillator()
      const decay = ctx.createGain()
      bass.frequency.setValueAtTime(92, ctx.currentTime)
      bass.frequency.exponentialRampToValueAtTime(28, ctx.currentTime + .28)
      decay.gain.setValueAtTime(.63, ctx.currentTime)
      decay.gain.exponentialRampToValueAtTime(.001, ctx.currentTime + .32)
      bass.connect(decay).connect(gain)
      bass.start()
      bass.stop(ctx.currentTime + .33)
    }
    source.start()
    source.onended = () => gain.disconnect()
  }
}

