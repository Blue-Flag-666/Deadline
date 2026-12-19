import type { RenderTiming } from './render.ts'

export type InputSource = 'keyboard' | 'touch'
const windowMs = 60_000
const round = (n: number) => Math.round(n * 100) / 100

// Match the report's hundredths of a millisecond without keeping and sorting
// a separate object for every frame. Accumulate unrounded values for averages.
class Samples {
  count = 0
  total = 0
  private bins = new Map<number, number>()
  add(n: number) {
    const bin = Math.round(n * 100)
    this.bins.set(bin, (this.bins.get(bin) ?? 0) + 1)
    this.count++
    this.total += n
  }
  percentile(p = .95) {
    let rank = Math.ceil(p * this.count)
    for (const key of [...this.bins.keys()].sort((a, b) => a - b)) {
      rank -= this.bins.get(key)!
      if (rank <= 0) return key / 100
    }
    return null
  }
  frameStats() {
    return { frames: this.count, averageFps: this.total ? round(1000 * this.count / this.total) : null,
      p95FrameMs: this.percentile(), p99FrameMs: this.percentile(.99) }
  }
}

class InputTimes {
  readonly total = new Samples()
  readonly prediction = new Samples()
  readonly render = new Samples()
  report() {
    return { samples: this.total.count, p95Ms: this.total.percentile(),
      p95ToPredictionMs: this.prediction.percentile(), p95PredictionToRenderMs: this.render.percentile() }
  }
}

export class RaceMetrics {
  readonly started = performance.now()
  readonly rtts = new Samples()
  private readonly inputs = new Samples()
  private readonly devices = { keyboard: new InputTimes(), touch: new InputTimes() }
  private readonly frames = new Samples()
  private readonly cpu = new Samples()
  private readonly draws = new Samples()
  private readonly trailMs = new Samples()
  private readonly bytes = new Samples()
  private readonly submit = new Samples()
  private readonly gpuFrames = new Samples()
  private readonly gpuPasses = new Samples()
  private readonly recent = new Float64Array(45)
  private recentMs = 0
  private readonly timeline: ReturnType<RaceMetrics['minuteReport']>[] = []
  private minute = new Samples()
  private minScale = Infinity
  private maxScale = 0
  private startSec = 0

  get fps() {
    return this.recentMs > 0 ? Math.round(1000 * Math.min(this.recent.length, this.frames.count) / this.recentMs) : 0
  }
  private minuteReport() {
    return { startSec: this.startSec, ...this.minute.frameStats(),
      minRenderScale: round(this.minScale), maxRenderScale: round(this.maxScale) }
  }
  frame(now: number, interval: number, scale: number) {
    const startSec = Math.floor(Math.max(0, now - this.started) / windowMs) * windowMs / 1000
    if (startSec !== this.startSec) {
      if (this.minute.count) this.timeline.push(this.minuteReport())
      this.startSec = startSec
      this.minute = new Samples()
      this.minScale = Infinity
      this.maxScale = 0
    }
    this.minScale = Math.min(this.minScale, scale)
    this.maxScale = Math.max(this.maxScale, scale)
    const i = this.frames.count % this.recent.length
    this.recentMs += interval - this.recent[i]
    this.recent[i] = interval
    this.frames.add(interval)
    this.minute.add(interval)
  }
  render(cpuMs: number, timing: RenderTiming) {
    this.cpu.add(cpuMs)
    this.draws.add(timing.drawCalls)
    this.trailMs.add(timing.trailUploadMs)
    this.bytes.add(timing.trailUploadBytes)
    this.submit.add(timing.sceneSubmitMs)
    if (timing.gpuFrameMs !== undefined) this.gpuFrames.add(timing.gpuFrameMs)
    if (timing.gpuPassMs !== undefined) this.gpuPasses.add(timing.gpuPassMs)
  }
  input(source: InputSource, at: number, predicted: number, rendered: number) {
    const device = this.devices[source]
    this.inputs.add(rendered - at)
    device.total.add(rendered - at)
    device.prediction.add(predicted - at)
    device.render.add(rendered - predicted)
  }
  report() {
    const frameTimeline = this.timeline.slice()
    if (this.minute.count) frameTimeline.push(this.minuteReport())
    return {
      ...this.frames.frameStats(), frameWindowSec: windowMs / 1000, frameTimeline,
      durationSec: Math.round((performance.now() - this.started) / 1000),
      p95RenderCpuMs: this.cpu.percentile(),
      renderStages: {
        p95DrawCalls: this.draws.percentile(), p95TrailUploadMs: this.trailMs.percentile(),
        totalTrailUploadBytes: this.bytes.total, p95TrailUploadBytes: this.bytes.percentile(),
        p95SceneSubmitMs: this.submit.percentile(),
        gpuFrameSamples: this.gpuFrames.count, p95GpuFrameMs: this.gpuFrames.percentile(),
        gpuPassSamples: this.gpuPasses.count, p95GpuPassMs: this.gpuPasses.percentile(),
      },
      p95RttMs: this.rtts.percentile(), rttSamples: this.rtts.count,
      p95InputToRenderMs: this.inputs.percentile(), inputSamples: this.inputs.count,
      inputBySource: { keyboard: this.devices.keyboard.report(), touch: this.devices.touch.report() },
    }
  }
}
