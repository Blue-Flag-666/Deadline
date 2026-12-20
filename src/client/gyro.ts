// Project gravity onto the right edge of the displayed screen. Raw Euler
// angles can jump by 180° when the phone passes through an upright position.
export function screenTilt(beta: number | null, gamma: number | null, angle: number) {
  if (beta === null || !Number.isFinite(beta)) return
  const rad = Math.PI / 180
  const rotation = (angle % 360 + 360) % 360
  const sideways = rotation === 90 || rotation === 270
  let down: number
  if (sideways) down = Math.sin(beta * rad)
  else {
    if (gamma === null || !Number.isFinite(gamma)) return
    down = Math.sin(gamma * rad) * Math.cos(beta * rad)
  }
  return (rotation >= 180 ? -1 : 1) * Math.asin(down) / rad
}

function screenAngle() {
  return screen.orientation?.angle ?? (window as Window & { orientation?: number }).orientation ?? 0
}

type Sensor = typeof DeviceOrientationEvent & { requestPermission?: () => Promise<string> }

export class GyroSteering {
  private generation = 0
  private listening = false
  private timer?: number
  private settlingUntil = 0
  private angle?: number
  private tilt = 0
  private center = 0
  pending = false
  get ready() { return this.listening && this.angle !== undefined }
  constructor(private changed: (error?: string) => void) {}

  // On iOS permission must be requested in the original user gesture.
  restore() {
    if ((window.DeviceOrientationEvent as Sensor | undefined)?.requestPermission) {
      const generation = this.generation
      window.addEventListener('click', () => {
        if (generation === this.generation) void this.enable()
      }, { once: true, capture: true })
    } else void this.enable()
  }

  async enable() {
    if (this.pending) return
    if (this.ready) {
      this.settlingUntil = 0
      this.center = this.tilt
      this.changed()
      return
    }
    if (!window.isSecureContext) return this.fail('陀螺仪需要 HTTPS 或 localhost')
    const sensor = window.DeviceOrientationEvent as Sensor | undefined
    if (!sensor) return this.fail('当前浏览器不支持设备方向传感器')
    const generation = ++this.generation
    this.pending = true
    this.changed()
    if (sensor.requestPermission) {
      let granted = false
      try { granted = await sensor.requestPermission() === 'granted' } catch { /* Retry from the calibration button. */ }
      if (generation !== this.generation) return
      if (!granted) return this.fail('未获得传感器权限，请允许访问运动与方向后点击启用')
    }
    this.listening = true
    window.addEventListener('deviceorientation', this.sample)
    this.recenter()
  }

  // A foreground transition or a screen flip invalidates the last reading.
  recenter(rotating = false) {
    if (!this.listening) return
    // The browser can rotate the viewport before the player finishes turning
    // the phone. Don't treat that intermediate angle as straight ahead.
    if (rotating) this.settlingUntil = performance.now() + 250
    this.angle = undefined
    this.pending = true
    clearTimeout(this.timer)
    if (!document.hidden) this.waitForReading()
    this.changed()
  }
  private waitForReading() {
    this.timer = window.setTimeout(() => this.fail('未收到有效的传感器数据，请检查浏览器权限'), 2500)
  }
  private sample = (event: DeviceOrientationEvent) => {
    if (document.hidden) return
    const angle = screenAngle()
    const tilt = screenTilt(event.beta, event.gamma, angle)
    if (tilt === undefined) {
      // A single empty event can follow a valid reading on startup.
      if (this.timer === undefined) this.waitForReading()
      return
    }
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    this.tilt = tilt
    if (this.angle === angle) {
      if (performance.now() < this.settlingUntil) this.center = tilt
      return
    }
    this.angle = angle
    this.center = tilt
    this.pending = false
    this.changed()
  }
  steer(deadzone: number, sensitivity: number) {
    if (!this.ready) return 0
    const delta = this.tilt - this.center
    return Math.sign(delta) * Math.min(1, Math.max(0, Math.abs(delta) - deadzone) * sensitivity / 28)
  }
  stop() {
    this.generation++
    clearTimeout(this.timer)
    window.removeEventListener('deviceorientation', this.sample)
    this.angle = undefined
    this.listening = this.pending = false
  }
  private fail(message: string) {
    this.stop()
    this.changed(message)
  }
}
