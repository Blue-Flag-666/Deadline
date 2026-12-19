// Four pressure pulses over a 720-degree cycle, with slightly different strengths.
// The rapid rise and longer decay excite the exhaust rather than set its tone.
function firingWave(ctx: BaseAudioContext) {
  const events = [[0, 1], [.25, .80], [.5, .92], [.75, .72]]
  const samples = Array.from({ length: 256 }, (_, index) => {
    const phase = index / 256
    return events.reduce((sum, [start, pressure]) => {
      const t = (phase - start + 1) % 1
      return sum + pressure * (Math.exp(-t * 43) - Math.exp(-t * 215) - .15 * Math.exp(-t * 18))
    }, 0)
  })
  const real = new Float32Array(41), imaginary = new Float32Array(41)
  for (let harmonic = 1; harmonic < real.length; harmonic++) {
    for (const [index, pressure] of samples.entries()) {
      const angle = 2 * Math.PI * harmonic * index / samples.length
      real[harmonic] += pressure * Math.cos(angle)
      imaginary[harmonic] += pressure * Math.sin(angle)
    }
  }
  return ctx.createPeriodicWave(real, imaginary)
}

export function createExhaust(ctx: BaseAudioContext, destination: AudioNode, flutter: AudioNode) {
  const pulse = ctx.createOscillator()
  pulse.setPeriodicWave(firingWave(ctx))
  pulse.frequency.value = 12.5
  flutter.connect(pulse.detune)
  const pressure = ctx.createGain()
  const mix = ctx.createGain()
  const dry = ctx.createGain()
  dry.gain.value = .135
  pulse.connect(pressure)
  pressure.connect(dry).connect(mix)

  // Body and outlet resonances stay at fixed pitches as engine speed changes.
  for (const [frequency, q, level] of [[105, 1.85, 1.48], [168, 2.05, 1.06], [292, 1.5, .56]]) {
    const mode = ctx.createBiquadFilter()
    mode.type = 'bandpass'
    mode.frequency.value = frequency
    mode.Q.value = q
    const amount = ctx.createGain()
    amount.gain.value = level
    pressure.connect(mode).connect(amount).connect(mix)
  }

  const reflection = ctx.createDelay(.04)
  reflection.delayTime.value = .0058
  const damping = ctx.createBiquadFilter()
  damping.type = 'lowpass'
  damping.frequency.value = 510
  const returnPath = ctx.createGain()
  returnPath.gain.value = .48
  const reflectedLevel = ctx.createGain()
  reflectedLevel.gain.value = .42
  pressure.connect(reflection).connect(damping)
  damping.connect(returnPath).connect(reflection)
  damping.connect(reflectedLevel).connect(mix)

  const saturation = ctx.createWaveShaper()
  saturation.curve = Float32Array.from({ length: 257 }, (_, i) =>
    Math.tanh((i / 128 - 1) * 1.45) / Math.tanh(1.45))
  saturation.oversample = '2x'
  const outlet = ctx.createBiquadFilter()
  outlet.type = 'lowpass'
  outlet.frequency.value = 245
  const output = ctx.createGain()
  output.gain.value = 0
  mix.connect(saturation).connect(outlet).connect(output).connect(destination)
  pulse.start()
  return {
    tune(rpm: number, revs: number, load: number, at: number) {
      const coast = (1 - load) * revs
      pulse.frequency.setTargetAtTime(rpm / 120, at, .027)
      pressure.gain.setTargetAtTime(.70 + load * .77 + coast * .62, at, .035)
      outlet.frequency.setTargetAtTime(205 + revs * 245 + load * (75 + revs * 680), at, .041)
      output.gain.setTargetAtTime((.93 - revs * (.32 + .25 * load) + coast * .28) * (1 - .74 * revs), at, .045)
    },
    mute() { output.disconnect(); pulse.stop() },
  }
}
