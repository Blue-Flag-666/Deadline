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

// iPadOS can report screen rotation and sensor axes relative to different
// orientations. With the screen facing the rider, the raised edge identifies
// screen-up. If the tablet is nearly flat or held diagonally, keep the last map.
function landscapeSensorAngle(beta: number | null, gamma: number | null) {
  const rightDown = screenTilt(beta, gamma, 0)
  const topUp = screenTilt(beta, gamma, 90)
  if (rightDown === undefined || topUp === undefined) return
  if (Math.abs(topUp) >= Math.max(12, 2 * Math.abs(rightDown))) return topUp > 0 ? 0 : 180
  if (Math.abs(rightDown) >= Math.max(12, 2 * Math.abs(topUp))) return rightDown < 0 ? 90 : 270
}

type Sensor = typeof DeviceOrientationEvent & { requestPermission?: () => Promise<string> }

export class GyroSteering {
  readonly isIPad = /iPad/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  private generation = 0
  private listening = false
  private timer?: number
  private settlingUntil = 0
  private angle?: number
  private sensorOffset = 0
  private lastReading?: DeviceOrientationEvent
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
    if (this.ready && this.lastReading) {
      this.settlingUntil = 0
      this.sample(this.lastReading, true)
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
  private sample = (event: DeviceOrientationEvent, manual = false) => {
    if (document.hidden) return
    const angle = screenAngle()
    const calibrating = manual || angle !== this.angle || performance.now() < this.settlingUntil
    // Lock the mapping while driving, even when steering past 45 degrees.
    if (this.isIPad && calibrating && innerWidth > innerHeight) {
      const sensorAngle = landscapeSensorAngle(event.beta, event.gamma)
      if (sensorAngle !== undefined) this.sensorOffset = sensorAngle - angle
    }
    const tilt = screenTilt(event.beta, event.gamma, angle + this.sensorOffset)
    if (tilt === undefined) {
      // A single empty event can follow a valid reading on startup.
      if (this.timer === undefined) this.waitForReading()
      return
    }
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    this.lastReading = event
    this.tilt = tilt
    if (!calibrating) return
    this.center = tilt
    if (this.angle === angle && !manual) return
    this.angle = angle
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
    this.lastReading = undefined
    this.listening = this.pending = false
  }
  private fail(message: string) {
    this.stop()
    this.changed(message)
  }
}
