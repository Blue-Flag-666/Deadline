import { COLORS, DEFAULT_KEYS, DEFAULT_PAD, DEFAULT_PAD_MENU, QUALITY, TICK_HZ, TOUCH_RESOLUTION } from '../config/defaults.ts'
import { clamp } from '../shared/physics.ts'
import { NEUTRAL } from '../shared/protocol.ts'
import type { Input } from '../shared/protocol.ts'
import type { Graphics } from './render.ts'
export type Action = keyof typeof DEFAULT_KEYS
export type MenuAction = keyof typeof DEFAULT_PAD_MENU
export const MENU_ACTIONS: Record<MenuAction, string> = { confirm: '菜单确认', back: '菜单返回', pause: '暂停／继续',
  up: '菜单上移', down: '菜单下移', left: '菜单左移', right: '菜单右移' }
export type TouchAction = 'steer' | 'throttle' | 'brake' | 'view' | 'rear' | 'skill'
type TouchPosition = { x: number; y: number; size: number }
export const ACTIONS: Record<Action, string> = { left: '左转', right: '右转', throttle: '油门', brake: '刹车', view: '切换视角', rear: '回头观察', skill: '使用技能' }
export const TOUCH_LABELS: Record<TouchAction, string> = { steer: '转向', throttle: '油门', brake: '刹车', view: '视角', rear: '回头', skill: '技能' }
export const VOLUMES = { volume: '主音量', motorVolume: '引擎与换挡', wallVolume: '光墙', hitVolume: '碰撞与爆炸', cueVolume: '比赛与技能提示' }
export type Volumes = Record<keyof typeof VOLUMES, number>
const TOUCH_DEFAULTS: Record<TouchAction, TouchPosition> = {
  steer: { x: 12, y: 81, size: 110 }, throttle: { x: 90, y: 79, size: 75 },
  brake: { x: 77, y: 88.5, size: 62 }, view: { x: 91, y: 52, size: 52 }, rear: { x: 81, y: 61, size: 57 },
  skill: { x: 71, y: 69, size: 54 },
}
export type Preferences = Volumes & {
  keys: Record<Action, string[]>; pad: Record<Action, string>; padMenu: Record<MenuAction, string>; padDevice: string; auto: boolean;
  deadzone: number; mouseSensitivity: number; name: string; color: number; preset: 'auto' | 'low' | 'medium' | 'high' | 'custom';
  graphics: Graphics; touchMode: 'joystick' | 'drag' | 'gyro'; opacity: number;
  gyroSensitivity: number; gyroDeadzone: number; dragSensitivity: number; touchLookSensitivity: number;
  positions: Record<TouchAction, TouchPosition>
}
export function defaults(): Preferences {
  return { keys: structuredClone(DEFAULT_KEYS), pad: { ...DEFAULT_PAD }, padMenu: { ...DEFAULT_PAD_MENU }, padDevice: '', auto: false, volume: .55,
    motorVolume: 1, wallVolume: 1, hitVolume: 1, cueVolume: 1,
    deadzone: .18, mouseSensitivity: 1, name: '车手', color: 0, preset: 'auto', graphics: { ...QUALITY.medium, dynamic: true, fps: 0,
      shake: true, backend: 'auto' }, touchMode: 'joystick', opacity: .76,
    gyroSensitivity: 1, gyroDeadzone: 3, dragSensitivity: 1, touchLookSensitivity: 1, positions: structuredClone(TOUCH_DEFAULTS) }
}
const STORE = 'deadline/preferences/v1'
export function readPreferences(): Preferences {
  const prefs = defaults()
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Partial<Preferences>
    // Keep valid bindings and settings even when an older save contains a broken field.
    const number = (value: unknown, fallback: number, min: number, max: number) =>
      typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, max) : fallback
    if (typeof saved.name === 'string' && saved.name.trim()) prefs.name = saved.name.trim().slice(0, 20)
    if (Number.isInteger(saved.color) && COLORS[saved.color!]) prefs.color = saved.color!
    if (typeof saved.padDevice === 'string') prefs.padDevice = saved.padDevice
    if (typeof saved.auto === 'boolean') prefs.auto = saved.auto
    if (saved.preset && ['auto', 'low', 'medium', 'high', 'custom'].includes(saved.preset)) prefs.preset = saved.preset
    if (saved.touchMode === 'drag' || saved.touchMode === 'gyro') prefs.touchMode = saved.touchMode
    for (const key of Object.keys(VOLUMES) as (keyof Volumes)[]) prefs[key] = number(saved[key], prefs[key], 0, 1)
    const ranges = { opacity: [.15, 1], deadzone: [0, .6], mouseSensitivity: [.1, 3],
      touchLookSensitivity: [.1, 3], gyroSensitivity: [.3, 3], gyroDeadzone: [0, 15], dragSensitivity: [.3, 2.5] } as const
    for (const key of Object.keys(ranges) as (keyof typeof ranges)[]) {
      const [min, max] = ranges[key]
      prefs[key] = number(saved[key], prefs[key], min, max)
    }
    const g = saved.graphics
    if (g) {
      if (g.backend === 'webgl' || g.backend === 'webgpu') prefs.graphics.backend = g.backend
      prefs.graphics.fps = Math.round(number(g.fps, 0, 0, 1000))
      prefs.graphics.scale = number(g.scale, prefs.graphics.scale, .5, 1.75)
      for (const key of ['bloom', 'shadows', 'particles', 'dynamic', 'shake'] as const) {
        if (typeof g[key] === 'boolean') prefs.graphics[key] = g[key]
      }
    }
    for (const action of Object.keys(prefs.keys) as Action[]) {
      const keys = saved.keys?.[action]
      if (Array.isArray(keys) && keys.length && keys.every(key => typeof key === 'string' && key.length)) prefs.keys[action] = keys
    }
    for (const device of ['pad', 'padMenu'] as const) {
      const bindings: Record<string, string> = prefs[device]
      const stored: Record<string, string> = saved[device] ?? {}
      for (const key of Object.keys(bindings)) {
        if (typeof stored[key] === 'string' && /^(?:b\d+|a\d+[+-])$/.test(stored[key])) bindings[key] = stored[key]
      }
    }
    for (const action of Object.keys(prefs.positions) as TouchAction[]) {
      const p = prefs.positions[action], old = saved.positions?.[action]
      p.size = number(old?.size, p.size, 36, 160)
      // Migrate only the original pairs that intersected in portrait.
      if (action === 'skill' && old?.x === 72 && old.y === 63 && saved.positions?.rear?.x === 81 && saved.positions.rear.y === 61) continue
      if (action === 'brake' && old?.x === 77 && old.y === 86 && saved.positions?.throttle?.x === 90 && saved.positions.throttle.y === 79) continue
      p.x = number(old?.x, p.x, 0, 100)
      p.y = number(old?.y, p.y, 0, 100)
    }
  } catch { /* private browsing or invalid JSON */ }
  return prefs
}
export function savePreferences(value: Preferences) {
  try { localStorage.setItem(STORE, JSON.stringify(value)) } catch { /* private browsing */ }
}
export function touchDevice() { return matchMedia('(any-pointer: coarse)').matches || navigator.maxTouchPoints > 0 }
function gyroScreenAngle() {
  return screen.orientation?.angle ?? (window as Window & { orientation?: number }).orientation ?? 0
}
export function autoGraphics() {
  return touchDevice() ? { ...QUALITY.medium, bloom: false, scale: clamp(devicePixelRatio, 1, TOUCH_RESOLUTION.max) }
    : { ...QUALITY.high, scale: 1 }
}
function rawPads() {
  try {
    return navigator.getGamepads?.() ?? []
  }
  catch { return [] }
}
export function listPads() { return Array.from(rawPads()).filter((pad): pad is Gamepad => !!pad?.connected) }
export function padDeviceKey(pad: Gamepad) { return JSON.stringify([pad.id, pad.index]) }
export function getPad(selection = '') {
  let match: Gamepad | undefined
  let matchingDevices = 0
  const identity = selection.slice(0, selection.lastIndexOf(','))
  for (const pad of rawPads()) {
    if (!pad?.connected) continue
    if (!selection) return pad
    const key = padDeviceKey(pad)
    if (key === selection) return pad
    if (key.slice(0, key.lastIndexOf(',')) === identity) { match = pad; matchingDevices++ }
  }
  return matchingDevices === 1 ? match : undefined
}
export function analog(pad: Gamepad | undefined, code: string, deadzone: number) {
  if (!pad) return 0
  if (code.startsWith('b')) return pad.buttons[Number(code.slice(1))]?.value ?? 0
  if (!/^a\d+[+-]$/.test(code)) return 0
  const value = (pad.axes[Number(code.slice(1, -1))] ?? 0) * (code.endsWith('-') ? -1 : 1)
  return clamp((value - deadzone) / (1 - deadzone), 0, 1)
}
export function pressedPadCodes(selection = '') {
  const pad = getPad(selection)
  if (!pad) return []
  return [
    ...Array.from(pad.buttons).flatMap((value, index) => value.value > .68 ? ['b' + index] : []),
    ...Array.from(pad.axes).flatMap((value, index) => Math.abs(value) > .72 ? ['a' + index + (value < 0 ? '-' : '+')] : []),
  ]
}
const keyNames: Record<string, string> = {
  ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
  Space: '空格', Enter: '回车', ShiftLeft: '左 Shift', ShiftRight: '右 Shift',
  ControlLeft: '左 Ctrl', ControlRight: '右 Ctrl', AltLeft: '左 Alt', AltRight: '右 Alt',
}
export function keyLabel(code: string) {
  return Object.hasOwn(keyNames, code) ? keyNames[code] : code.replace(/^Key|^Digit/, '')
}
export function padLabel(code: string) {
  const names: Record<string, string> = { 'a0+': '左摇杆 →', 'a0-': '左摇杆 ←', b0: 'A／×', b1: 'B／○', b2: 'X／□', b9: 'Menu／Options', b7: 'RT／R2', b6: 'LT／L2', b3: 'Y／△', b11: '右摇杆按下',
    b12: '十字键 ↑', b13: '十字键 ↓', b14: '十字键 ←', b15: '十字键 →' }
  return names[code] ?? (code.startsWith('b') ? '按钮 ' + code.slice(1) : '轴 ' + code.slice(1))
}
export class Controls {
  private keys = new Set<string>()
  private touch = new Map<number, { action: TouchAction; node: HTMLElement; x: number; range: number }>()
  private steeringPointer?: number
  private layoutDirty = false
  private turn = 0
  private keySteer = 0
  private gyro = 0
  private gyroOrigin = 0
  private lastScreenAngle?: number
  private gyroOn = false
  private recenter = false
  private heldPadView = false
  private heldPadSkill = false
  private spectatorStickReady = false
  private skillPress = false
  private suspended = false
  private drivingPad = ''
  private waitForPadRelease = false
  seq = 0
  first = false
  enabled = false
  editing = false
  capture?: (event: KeyboardEvent) => void
  constructor(
    public preferences: Preferences,
    private overlay: HTMLElement,
    private onSave: () => void,
    private onDriveTouch: () => void,
  ) {
    // WebKit can emit a native pinch gesture over a scrollable dialog.
    document.addEventListener('gesturestart', event => {
      if (navigator.maxTouchPoints > 0) event.preventDefault()
    }, { passive: false })
    document.addEventListener('contextmenu', event => {
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) return
      if (event.pointerType === 'touch' || (!event.pointerType && matchMedia('(pointer: coarse)').matches)) {
        event.preventDefault()
      }
    })
    window.addEventListener('keydown', event => {
      if (this.capture) { event.preventDefault(); this.capture(event); return }
      if (!this.acceptsInput() || (event.target instanceof HTMLElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName))) return
      if (Object.values(preferences.keys).flat().includes(event.code)) event.preventDefault()
      if (!event.repeat && !this.keys.has(event.code)) {
        if (preferences.keys.skill.includes(event.code)) this.skillPress = true
        if (preferences.keys.view.includes(event.code)) this.first = !this.first
      }
      this.keys.add(event.code)
    })
    window.addEventListener('keyup', event => this.keys.delete(event.code), true)
    const interrupt = () => {
      this.clear()
      this.waitForPadRelease = true
    }
    window.addEventListener('blur', () => {
      this.suspended = true
      interrupt()
    })
    window.addEventListener('focus', () => {
      this.suspended = false
      this.calibrate(true)
    })
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) interrupt()
      else this.calibrate(true)
    })
    const rotate = () => {
      this.clearTouch()
      if (gyroScreenAngle() !== this.lastScreenAngle) this.calibrate(true)
    }
    if (screen.orientation) screen.orientation.addEventListener('change', rotate)
    else window.addEventListener('orientationchange', rotate)
    window.addEventListener('pagehide', interrupt)
    window.addEventListener('pointerup', event => this.releaseTouch(event.pointerId), true)
    window.addEventListener('pointercancel', event => this.releaseTouch(event.pointerId), true)
    this.build()
  }
  clear() {
    this.keys.clear()
    this.clearTouch()
    this.keySteer = 0
    this.heldPadView = true
    this.skillPress = false
    this.heldPadSkill = true
    this.spectatorStickReady = false
  }
  private clearTouch() {
    for (const { node } of this.touch.values()) node.classList.remove('pressed')
    this.touch.clear()
    this.steeringPointer = undefined
    this.turn = 0
    this.overlay.style.removeProperty('--turn')
    this.saveLayout()
  }
  private saveLayout() {
    if (!this.layoutDirty) return
    this.layoutDirty = false
    this.onSave()
  }
  releaseGamepad() { this.waitForPadRelease = true }
  private calibrate(onNextSample = false) {
    this.gyroOrigin = this.gyro
    this.recenter = onNextSample
  }
  async enableGyro() {
    if (!window.isSecureContext || !('DeviceOrientationEvent' in window)) throw new Error('陀螺仪需要支持传感器的 HTTPS 浏览器')
    const orientation = DeviceOrientationEvent as typeof DeviceOrientationEvent & { requestPermission?: () => Promise<string> }
    if (orientation.requestPermission && await orientation.requestPermission() !== 'granted') throw new Error('陀螺仪权限未开启')
    if (this.gyroOn) { this.calibrate(); return }
    await new Promise<void>((resolve, reject) => {
      const sample = (event: DeviceOrientationEvent) => {
        if (event.beta === null || event.gamma === null) return
        const angle = gyroScreenAngle()
        const rotated = this.lastScreenAngle !== angle
        this.lastScreenAngle = angle
        const rad = angle * Math.PI / 180
        this.gyro = event.gamma * Math.cos(rad) + event.beta * Math.sin(rad)
        if (this.recenter || rotated) this.calibrate()
        if (this.gyroOn) return
        clearTimeout(timeout)
        this.gyroOn = true
        this.calibrate()
        resolve()
      }
      const timeout = window.setTimeout(() => {
        window.removeEventListener('deviceorientation', sample)
        reject(new Error('未收到陀螺仪数据，已保留触控转向'))
      }, 2500)
      window.addEventListener('deviceorientation', sample)
    })
  }
  build() {
    this.clearTouch()
    this.overlay.replaceChildren()
    this.overlay.classList.toggle('editing', this.editing)
    this.overlay.dataset.mode = this.preferences.touchMode === 'gyro' && !this.gyroOn ? 'joystick' : this.preferences.touchMode
    this.overlay.style.setProperty('--touch-opacity', String(this.preferences.opacity))
    const drag = document.createElement('div')
    drag.className = 'drag-area'
    drag.setAttribute('aria-hidden', 'true')
    this.overlay.append(drag)
    this.connect(drag, 'steer', false)
    for (const action of Object.keys(TOUCH_LABELS) as TouchAction[]) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'touch-button touch-' + action
      const label = document.createElement('span')
      label.textContent = TOUCH_LABELS[action]
      button.append(label)
      button.setAttribute('aria-label', TOUCH_LABELS[action])
      this.locate(button, action)
      this.overlay.append(button)
      this.connect(button, action, true)
    }
  }
  private locate(node: HTMLElement, action: TouchAction) {
    const { x, y, size } = this.preferences.positions[action]
    // A layout saved on a tablet may later be used in a narrow split-screen window.
    const position = (percent: number) => `clamp(${size / 2}px, ${percent}%, 100% - ${size / 2}px)`
    node.style.left = position(x)
    node.style.top = position(y)
    node.style.width = node.style.height = size + 'px'
    node.style.fontSize = clamp(size * (action === 'steer' ? .125 : .24), 9, 17) + 'px'
  }
  private connect(node: HTMLElement, action: TouchAction, movable: boolean) {
    node.addEventListener('pointerdown', event => {
      if (this.editing ? !movable : !this.acceptsInput()) return
      event.preventDefault()
      // A quick tap may finish before the next driving input sample.
      if (!this.editing && action === 'view') this.first = !this.first
      if (!this.editing && action === 'steer') {
        if (this.steeringPointer !== undefined) return
        this.steeringPointer = event.pointerId
      }
      node.setPointerCapture(event.pointerId)
      const rect = action === 'steer' && movable ? node.getBoundingClientRect() : undefined
      const x = rect ? rect.left + rect.width / 2 : event.clientX
      const range = rect ? rect.width * .41 : 95 / this.preferences.dragSensitivity
      this.touch.set(event.pointerId, { action, node, x, range })
      node.classList.add('pressed')
      if (!this.editing && action === 'skill') this.skillPress = true
      if (!this.editing && rect) this.updateTouchTurn((event.clientX - x) / range)
      if (!this.editing && (action === 'throttle' || action === 'brake')) this.onDriveTouch()
    })
    node.addEventListener('pointermove', event => {
      const touch = this.touch.get(event.pointerId)
      if (!touch || !node.hasPointerCapture(event.pointerId)) return
      if (this.editing && movable) {
        const rect = this.overlay.getBoundingClientRect()
        const button = node.getBoundingClientRect()
        const xEdge = button.width / rect.width * 50
        const yEdge = button.height / rect.height * 50
        this.preferences.positions[action].x = clamp((event.clientX - rect.left) / rect.width * 100, xEdge, 100 - xEdge)
        this.preferences.positions[action].y = clamp((event.clientY - rect.top) / rect.height * 100, yEdge, 100 - yEdge)
        this.layoutDirty = true
        this.locate(node, action)
      } else if (action === 'steer') {
        this.updateTouchTurn((event.clientX - touch.x) / touch.range)
      }
    })
    node.addEventListener('lostpointercapture', event => this.releaseTouch(event.pointerId))
  }
  private releaseTouch(id: number) {
    const touch = this.touch.get(id)
    if (!touch) return
    this.touch.delete(id)
    if (![...this.touch.values()].some(other => other.node === touch.node)) touch.node.classList.remove('pressed')
    if (id === this.steeringPointer) {
      this.steeringPointer = undefined
      this.turn = 0
      this.overlay.style.removeProperty('--turn')
    }
    this.saveLayout()
  }
  private updateTouchTurn(value: number) {
    const turn = clamp(value, -1, 1)
    if (Math.abs(this.turn) < .1 && Math.abs(turn) >= .1) this.onDriveTouch()
    this.turn = turn
    if (this.overlay.dataset.mode === 'joystick') this.overlay.style.setProperty('--turn', turn * 55 + '%')
  }
  private acceptsInput() { return this.enabled && !this.suspended && !document.hidden }
  private samplePad() {
    const pad = getPad(this.preferences.padDevice)
    const device = pad ? padDeviceKey(pad) : ''
    if (device !== this.drivingPad) {
      this.drivingPad = device
      this.waitForPadRelease = true
    }
    if (this.waitForPadRelease) {
      this.waitForPadRelease = Object.values(this.preferences.pad)
        .some(code => analog(pad, code, this.preferences.deadzone) > .05)
      if (this.waitForPadRelease) return undefined
    }
    return pad
  }
  private state(action: Action, pad: Gamepad | undefined) {
    for (const key of this.preferences.keys[action]) if (this.keys.has(key)) return 1
    for (const touch of this.touch.values()) if (touch.action === action) return 1
    return analog(pad, this.preferences.pad[action], this.preferences.deadzone)
  }
  private updatePadView(pad: Gamepad | undefined) {
    const view = analog(pad, this.preferences.pad.view, this.preferences.deadzone) > .5
    if (view && !this.heldPadView) this.first = !this.first
    this.heldPadView = view
  }
  sampleRearView() {
    if (!this.acceptsInput()) return false
    const pad = this.samplePad()
    this.updatePadView(pad)
    return this.state('rear', pad) > .5
  }
  spectatorStep() {
    if (!this.acceptsInput()) return 0
    const pad = this.samplePad()
    const { pad: bindings, deadzone } = this.preferences
    const turn = analog(pad, bindings.right, deadzone) - analog(pad, bindings.left, deadzone)
    if (Math.abs(turn) < .3) this.spectatorStickReady = true
    if (!this.spectatorStickReady || Math.abs(turn) < .68) return 0
    this.spectatorStickReady = false
    return Math.sign(turn)
  }
  sampleDriving(): Input {
    if (!this.acceptsInput()) return { ...NEUTRAL, seq: this.seq }
    const pad = this.samplePad()
    this.updatePadView(pad)
    const keyRight = this.preferences.keys.right.some(key => this.keys.has(key))
    const keyLeft = this.preferences.keys.left.some(key => this.keys.has(key))
    const desired = Number(keyRight) - Number(keyLeft)
    const steeringStep = .38 * 60 / TICK_HZ
    this.keySteer += clamp(desired - this.keySteer, -steeringStep, steeringStep)
    let turn = keyRight || keyLeft ? this.keySteer
      : analog(pad, this.preferences.pad.right, this.preferences.deadzone) - analog(pad, this.preferences.pad.left, this.preferences.deadzone)
    if (!turn && !keyRight && !keyLeft) {
      if (this.preferences.touchMode === 'gyro' && this.gyroOn) {
        const value = (this.gyro - this.gyroOrigin + 540) % 360 - 180
        const directional = Math.sign(value) * Math.max(0, Math.abs(value) - this.preferences.gyroDeadzone)
        turn = clamp(directional * this.preferences.gyroSensitivity / 28, -1, 1)
      } else turn = this.turn
      if (!turn) turn = this.keySteer
    }
    const heldPadSkill = analog(pad, this.preferences.pad.skill, this.preferences.deadzone) > .5
    const activate = this.skillPress || (heldPadSkill && !this.heldPadSkill)
    this.skillPress = false
    this.heldPadSkill = heldPadSkill
    return { steer: turn, throttle: this.state('throttle', pad), brake: this.state('brake', pad), auto: this.preferences.auto, seq: this.seq,
      ...(activate ? { ability: 'activate' } : {}) }
  }
}

