import type { Rider, Trail } from '../shared/protocol.ts'

const FULL_TILT = 38 * Math.PI / 180
const LOOP_PITCH = 2 ** (2 / 12) // Two semitones, including the filter sweep.
const LOOP_GAIN = 10 ** (-8 / 20) // -8 dB

type Voice = {
  source: AudioBufferSourceNode
  gain: GainNode
  filter: BiquadFilterNode
  slowTilt: number
  level: number
}

// Resonant noise with irregular gaps between electrical contacts.
function arc(ctx: BaseAudioContext, starting: boolean) {
  const duration = starting ? .28 : 1.92
  const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * duration), ctx.sampleRate)
  const samples = buffer.getChannelData(0)
  const tau = 2 * Math.PI
  const bass = 1 - Math.exp(-tau * 155 / ctx.sampleRate)
  const sub = 1 - Math.exp(-tau * 44 / ctx.sampleRate)
  let pressure = 0
  let drift = 0
  let last = 0
  let previous = 0
  let nextContact = 0
  let strength = 0
  let feedback = 0
  const decay = Math.exp(-tau * (starting ? 930 : 470) / ctx.sampleRate)
  for (let i = 0; i < samples.length; i++) {
    const t = i / ctx.sampleRate
    if (i >= nextContact) {
      const center = starting ? 4100 + Math.random() * 3200 : 1150 + Math.random() * 2600
      feedback = 2 * decay * Math.cos(tau * center / ctx.sampleRate)
      strength = i === 0 ? 1 : .12 + Math.random() ** 2
      nextContact = i + ctx.sampleRate * (.002 + Math.random() * (starting ? .012 : .032))
    }
    const noise = Math.random() * 2 - 1
    const resonant = noise + feedback * last - decay * decay * previous
    const sparks = (resonant - previous) * strength * Math.sqrt(1 - decay)
    previous = last
    last = resonant
    pressure += bass * (noise - pressure)
    drift += sub * (pressure - drift)
    const attack = Math.min(1, t / .0007)
    const fade = Math.min(1, (duration - t) / (starting ? .052 : .35))
    const crunch = starting ? 0 : 6 * (pressure - drift) * Math.exp(-5 * t)
    const staticBurst = (sparks + noise * .18) * Math.exp(-(starting ? 3 : 2.35) * t)
    samples[i] = attack * fade * Math.tanh(1.6 * (crunch + staticBurst))
  }
  return buffer
}

function currentLoop(ctx: BaseAudioContext) {
  const rate = ctx.sampleRate
  const buffer = ctx.createBuffer(1, rate * 4, rate)
  const samples = buffer.getChannelData(0)
  // Each discharge rings briefly and drops in pitch as it loses energy.
  // Wrap its decay into the start of the buffer for a continuous loop.
  let hz = 850
  for (let start = 0; start < samples.length;) {
    hz += (550 + 650 * Math.random() - hz) * .14
    const spark = Math.random() ** 6
    const level = .35 + .18 * Math.random() + .22 * spark
    const drop = 1.05 + .45 * Math.random() + .8 * spark
    for (let j = 0; j < rate * .017; j++) {
      const t = j / rate
      const phase = 2 * Math.PI * (hz * t + drop * (1 - Math.exp(-550 * t)))
      const envelope = (1 - Math.exp(-5600 * t)) * Math.exp(-355 * t)
      const current = Math.sin(phase) + (.42 + spark * .45) * Math.sin(2.07 * phase)
      samples[(start + j) % samples.length] += level * envelope * current
    }
    start += Math.round(rate * (.0022 + .0024 * Math.random()))
  }
  return buffer
}

export function createTrailAudio(ctx: BaseAudioContext, destination: AudioNode) {
  const start = arc(ctx, true)
  const end = arc(ctx, false)
  const loop = currentLoop(ctx)
  const voices = new Map<string, Voice>()
  const bus = ctx.createGain()
  bus.connect(destination)
  let resuming = false

  function play(buffer: AudioBuffer, level: number, at: number) {
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.playbackRate.value = .94 + Math.random() * .12
    const gain = ctx.createGain()
    gain.gain.value = level
    source.connect(gain).connect(bus)
    source.start(at)
    source.onended = () => gain.disconnect()
  }

  function stop(id: string, voice: Voice) {
    voice.gain.gain.setTargetAtTime(0, ctx.currentTime, .014)
    voice.source.stop(ctx.currentTime + .09)
    voice.source.onended = () => voice.gain.disconnect()
    voices.delete(id)
  }

  function onExplosion(id: string, local: boolean, at: number) {
    const voice = voices.get(id)
    if (!voice) return
    stop(id, voice)
    if (local) play(end, voice.level * .32, at)
  }

  function ready() {
    if (resuming) bus.gain.setTargetAtTime(1, ctx.currentTime, .025)
    resuming = false
  }

  return {
    ready,
    onExplosion,
    silence() {
      if (resuming) return
      bus.gain.setTargetAtTime(0, ctx.currentTime, .012)
      for (const [id, voice] of voices) stop(id, voice)
      resuming = true
    },
    update(riders: readonly Rider[], listener: Rider | undefined, ends: ReadonlyMap<string, Trail>,
      dt: number, bikeTilt: (id: string) => number) {
      const now = ctx.currentTime
      const silentStart = resuming
      ready()
      for (const [id, voice] of voices) if (!ends.has(id)) stop(id, voice)
      for (const rider of riders) {
        if (!rider.alive || !ends.has(rider.id)) continue
        const distance = listener ? Math.hypot(listener.x - rider.x, listener.y - rider.y, listener.z - rider.z) : 0
        const level = rider === listener ? 1 : .38 / (1 + (distance / 16) ** 2)
        const tilt = Math.min(1, bikeTilt(rider.id) / FULL_TILT)
        let voice = voices.get(rider.id)
        if (!voice) {
          const source = ctx.createBufferSource()
          source.buffer = loop
          source.loop = true
          source.playbackRate.value = LOOP_PITCH
          const filter = ctx.createBiquadFilter()
          filter.type = 'bandpass'
          filter.frequency.value = 1280 * LOOP_PITCH
          filter.Q.value = .9
          const gain = ctx.createGain()
          gain.gain.value = 0
          source.connect(filter).connect(gain).connect(bus)
          source.start(now, Math.random() * loop.duration)
          voice = { source, filter, gain, slowTilt: tilt, level }
          voices.set(rider.id, voice)
          if (!silentStart) play(start, level * .22, now)
        }
        // Lead the slower tilt envelope on entry and dip below it on exit.
        voice.slowTilt += (tilt - voice.slowTilt) * (1 - Math.exp(-dt / .24))
        const swing = Math.max(-1, Math.min(1, (tilt - voice.slowTilt) * 3.5))
        voice.level = level
        const brightness = 1280 + tilt * 880 + swing * 540
        const pitch = 1 + tilt * .12 + swing * .09
        voice.filter.frequency.setTargetAtTime(brightness * LOOP_PITCH, now, .035)
        voice.source.playbackRate.setTargetAtTime(pitch * LOOP_PITCH, now, .044)
        const cruise = .019
        const sweep = tilt * .026 + Math.abs(swing) * .084
        // Favor steady cruising over the brief peaks during turns.
        const loopLevel = rider === listener ? cruise * 3.8 + sweep * 1.9 : cruise + sweep
        voice.gain.gain.setTargetAtTime(level * loopLevel * LOOP_GAIN, now, .04)
      }
    },
  }
}
