import { SUDDEN_COUNTDOWN_SECONDS, suddenDeathStart, type Rules } from '../config/defaults.ts'
import type { Frame } from '../shared/protocol.ts'

// The first second of every grid is quiet, including the end of a victory clip.
export function startCountdown(frame?: Pick<Frame, 'phase' | 'phaseLeft'>) {
  if (frame?.phase !== 'countdown' || frame.phaseLeft <= 0 || frame.phaseLeft > 3) return 0
  return Math.ceil(frame.phaseLeft)
}

// Drive both the central banner and the beep from the same simulation second.
export function suddenDeathCountdown(frame: Frame, rules: Rules) {
  if (frame.phase !== 'playing' || !rules.shrinking || frame.suddenDeath) return 0
  const seconds = Math.ceil(suddenDeathStart(rules) - frame.time - 1e-9)
  return seconds > 0 && seconds <= SUDDEN_COUNTDOWN_SECONDS ? seconds : 0
}

export type Cue = 'three' | 'two' | 'one' | 'go' | 'pickupJump' | 'pickupBoost' | 'jump' | 'boost'
  | 'contact' | 'landing' | 'outside' | 'suddenTick' | 'sudden'

const lengths: Record<Cue, number> = {
  three: .26, two: .26, one: .26, go: .65,
  pickupJump: .32, pickupBoost: .32, jump: .48, boost: .75,
  contact: .32, landing: .24, outside: .31, suddenTick: .14, sudden: .84,
}

export function createCue(ctx: BaseAudioContext, cue: Cue) {
  const rate = ctx.sampleRate
  const buffer = ctx.createBuffer(1, Math.ceil(rate * lengths[cue]), rate)
  const samples = buffer.getChannelData(0)
  const tau = Math.PI * 2

  // Exponential pitch glide with a short attack and a ringing decay.
  function tone(start: number, duration: number, from: number, to: number, level: number, attack = .004) {
    const offset = Math.round(start * rate)
    const slope = Math.log(to / from) / duration
    let phase = 0
    for (let i = 0; i < duration * rate; i++) {
      const t = i / rate
      const envelope = Math.min(1, t / attack) * (1 - t / duration) ** 2
      phase += tau * from * Math.exp(slope * t) / rate
      samples[offset + i] += level * envelope * Math.sin(phase + .24 * Math.sin(phase * 2))
    }
  }

  // Sweep a band of noise for short impacts and air movement.
  function rush(duration: number, from: number, to: number, level: number) {
    const decay = Math.exp(-tau * 280 / rate)
    let last = 0, previous = 0
    for (let i = 0; i < duration * rate; i++) {
      const u = i / (duration * rate)
      const hz = from + (to - from) * Math.sqrt(u)
      const next = Math.random() * 2 - 1 + 2 * decay * Math.cos(tau * hz / rate) * last - decay ** 2 * previous
      const air = (next - previous) * Math.sqrt(1 - decay)
      samples[i] += level * Math.tanh(air) * Math.min(1, u * 9) * (1 - u) ** 1.6
      previous = last
      last = next
    }
  }

  switch (cue) {
    case 'contact':
      // Short scrape over the low impulse, with a quieter secondary rattle.
      rush(.055, 3300, 1100, .22)
      rush(.29, 1330, 230, .19)
      tone(0, .14, 164, 48, .27, .001)
      tone(.01, .26, 397, 308, .067)
      tone(.054, .1, 252, 90, .082)
      break
    case 'landing':
      tone(0, .17, 125, 47, .236, .001)
      tone(.042, .17, 143, 72, .086)
      rush(.17, 880, 200, .13)
      break
    case 'outside':
      for (const start of [0, .13]) {
        tone(start, .15, 590, 460, .11)
        tone(start, .12, 885, 690, .045)
      }
      break
    case 'suddenTick':
      // A fixed-pitch timer pulse with a short attack and a click-free release.
      for (let i = 0; i < samples.length; i++) {
        const t = i / rate
        const phase = tau * 1200 * t
        const gate = Math.min(1, t / .003) * Math.min(1, (.14 - t) / .045) ** 2
        samples[i] = gate * (.16 * Math.sin(phase) + .026 * Math.sin(phase * 3))
      }
      break
    case 'sudden':
      rush(.78, 1450, 170, .17)
      for (const start of [0, .19]) {
        tone(start, .46, 118, 51, .26)
        tone(start, .6, 295, 213, .10, .018)
        tone(start, .56, 439, 319, .071, .018)
      }
      break
    case 'three':
    case 'two':
    case 'one':
    case 'go': {
      const go = cue === 'go'
      const hz = go ? 860 : 430
      const hold = go ? .235 : .085
      const release = go ? .075 : .024
      rush(.048, 3900, 780, go ? .24 : .18)
      rush(go ? .56 : .19, 840, 160, go ? .24 : .14)
      for (let i = 0; i < samples.length; i++) {
        const t = i / rate
        const attack = Math.min(1, t / .002)
        const gate = Math.exp(-Math.max(0, t - hold) / release)
        const phase = tau * hz * t
        const signal = Math.tanh(1.7 * Math.sin(phase) + .45 * Math.sin(2 * phase))
        // Settle onto the low fundamental within the first few cycles.
        const impact = tau * ((go ? 61 : 82) * t + 1.35 * (1 - Math.exp(-110 * t)))
        const body = Math.sin(impact) + .35 * Math.sin(2 * impact)
        const weight = (go ? .42 : .32) * Math.exp(-t / (go ? .125 : .068))
        const fade = Math.min(1, (samples.length - i) / (.015 * rate))
        samples[i] = fade * .72 * Math.tanh((samples[i] + attack *
          (body * weight + signal * gate * (go ? .175 : .145))) / .72)
      }
      break
    }
    case 'pickupJump':
    case 'pickupBoost': {
      const hz = cue === 'pickupJump' ? 1175 : 880
      tone(0, .09, hz * .75, hz * .75, .108)
      rush(.07, 4400, 1700, .09)
      tone(.046, .25, hz, hz, .115)
      tone(.075, .21, hz * 1.5, hz * 1.5, .068)
      break
    }
    case 'jump':
      tone(0, .18, 155, 60, .19)
      tone(.012, .32, 710, 1430, .064, .028)
      tone(.046, .33, 1140, 2080, .045, .044)
      rush(.42, 420, 3900, .225)
      break
    case 'boost':
      tone(0, .36, 166, 57, .21)
      tone(0, .094, 1420, 380, .06)
      tone(.05, .59, 310, 620, .068, .085)
      rush(.72, 3100, 360, .26)
      break
  }
  return buffer
}
