// Render once per audio context so a pile-up only needs one source per bike.
export function createBikeExplosion(ctx: BaseAudioContext) {
  const rate = ctx.sampleRate
  const buffer = ctx.createBuffer(1, Math.ceil(rate * 2), rate)
  const samples = buffer.getChannelData(0)
  const tau = 2 * Math.PI
  const low = 1 - Math.exp(-tau * 138 / rate)
  const sub = 1 - Math.exp(-tau * 31 / rate)
  const mid = 1 - Math.exp(-tau * 960 / rate)
  const air = 1 - Math.exp(-tau * 4300 / rate)
  let pressure = 0
  let drift = 0
  let body = 0
  let debris = 0
  // A damped pressure resonance, excited by the blast's turbulence.
  const damping = Math.exp(-tau * 8 / rate)
  const feedback = 2 * damping * Math.cos(tau * 56 / rate)
  let last = 0
  let previous = 0
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate
    const noise = Math.random() * 2 - 1
    pressure += low * (noise - pressure)
    drift += sub * (pressure - drift)
    body += mid * (noise - body)
    debris += air * (noise - debris)
    const resonant = noise + feedback * last - damping * damping * previous
    const shock = (resonant - previous) * Math.sqrt(1 - damping)
    previous = last
    last = resonant
    const crack = noise * (1.35 * Math.exp(-70 * t) + .38 * Math.exp(-9 * t))
    const roar = (body - pressure) * 3.6 * Math.exp(-6.2 * t)
    const hiss = (debris - body) * 1.2 * Math.exp(-10 * t)
    const pressureWave = 8.6 * (pressure - drift) + .82 * shock
    const boom = pressureWave * Math.exp(-2.6 * t) * Math.exp(-3 * Math.max(0, t - .44))
    samples[i] = (crack + roar + hiss + boom) * Math.min(1, t / .0004)
  }

  // Early reflections broaden the blast without extending the sharp attack.
  for (const delay of [.038, .081, .147]) {
    const offset = Math.round(delay * rate)
    for (let i = samples.length - 1; i >= offset; i--) samples[i] += .3 * samples[i - offset]
  }

  for (let i = 0; i < samples.length; i++) {
    samples[i] = Math.tanh(samples[i]) * Math.min(1, (samples.length - i) / (.1 * rate))
  }
  return buffer
}
