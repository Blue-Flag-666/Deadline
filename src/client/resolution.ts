import { TOUCH_RESOLUTION } from '../config/defaults.ts'

// Work in CSS pixels. A probe lasts one sample window at any refresh rate.
export class Resolution {
  scale = 1
  private maximum = 1
  private minimum = 1
  private target = 0
  private seconds = 0
  private frames = 0
  private slowest = 0
  private stable = 0
  private retryAfter = 0
  private rejected?: number
  private probe?: { scale: number; mean: number }

  configure(maximum: number, dynamic: boolean, automaticTouch: boolean) {
    this.maximum = maximum
    this.minimum = !dynamic ? maximum : automaticTouch ? TOUCH_RESOLUTION.min : Math.max(.45, maximum * .63)
    this.scale = automaticTouch && dynamic ? Math.min(maximum, TOUCH_RESOLUTION.initial) : maximum
    this.reset()
  }

  reset() {
    this.stable = this.frames = this.seconds = this.slowest = this.retryAfter = this.target = 0
    this.probe = this.rejected = undefined
  }

  sample(dt: number, target: number) {
    if (this.maximum === this.minimum || dt <= 0) return false
    if (Math.abs(this.target - target) > .001) {
      const prior = this.probe
      this.reset()
      this.target = target
      if (prior) { this.scale = prior.scale; return true }
      return false
    }
    this.seconds += dt
    this.slowest = Math.max(this.slowest, dt)
    this.frames++
    if (this.seconds < .65) return false
    const elapsed = this.seconds
    // A single stall during shader compilation or an OS interruption isn't sustained GPU load.
    const mean = (elapsed - this.slowest) / Math.max(1, this.frames - 1)
    this.frames = this.seconds = this.slowest = 0
    this.retryAfter -= elapsed
    const previous = this.scale
    const probe = this.probe
    this.probe = undefined
    if (probe && previous > probe.scale && mean > target * 1.1) {
      // More pixels cost us the requested cadence. Don't keep resizing back and forth.
      this.scale = probe.scale
      this.retryAfter = 20
    } else if (probe && previous < probe.scale && Math.abs(mean - probe.mean) < probe.mean * .05) {
      // Lower resolution didn't help a CPU bottleneck or browser throttling.
      this.scale = probe.scale
      this.rejected = probe.mean
    } else if (mean > target * 1.19 && previous > this.minimum) {
      this.stable = 0
      if (this.rejected === undefined || Math.abs(mean - this.rejected) > this.rejected * .12) {
        this.rejected = undefined
        this.retryAfter = 10
        this.probe = { scale: previous, mean }
        this.scale = Math.max(this.minimum, previous * .82)
      }
    } else if (mean < target * 1.045) {
      this.rejected = undefined
      if (previous === this.maximum) return false
      this.stable += elapsed
      if (this.stable >= 1.25 && this.retryAfter <= 0) {
        this.probe = { scale: previous, mean }
        this.scale = Math.min(this.maximum, previous + .15)
        this.stable = 0
      }
    } else this.stable = 0
    return previous !== this.scale
  }
}
