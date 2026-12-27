import { CAMERA, COLORS, DEFAULT_KEYS, DEFAULT_PAD, DEFAULT_PAD_MENU, QUALITY, TICK_HZ, TOUCH_RESOLUTION } from '../config/defaults.ts'
import { clamp } from '../shared/physics.ts'
import { NEUTRAL } from '../shared/protocol.ts'
import type { Input } from '../shared/protocol.ts'
import { readSoundtrack, type Soundtrack } from '../shared/soundtrack.ts'
import type { Graphics } from './render.ts'
import type { GyroSteering } from './gyro.ts'
export type Action = keyof typeof DEFAULT_KEYS
export type MenuAction = keyof typeof DEFAULT_PAD_MENU
export const MENU_ACTIONS: Record<MenuAction, string> = { confirm: '菜单确认', back: '菜单返回', pause: '暂停／继续',
  up: '菜单上移', down: '菜单下移', left: '菜单左移', right: '菜单右移' }
export type TouchAction = 'steer' | 'throttle' | 'brake' | 'view' | 'rear' | 'skill'
type TouchPosition = { x: number; y: number; size: number }
export const ACTIONS: Record<Action, string> = { left: '左转', right: '右转', throttle: '油门', brake: '刹车', view: '切换视角', rear: '回头观察', skill: '使用技能' }
export const TOUCH_LABELS: Record<TouchAction, string> = { steer: '转向', throttle: '油门', brake: '刹车', view: '视角', rear: '回头', skill: '技能' }
export const VOLUMES = { volume: '主音量', musicVolume: '背景音乐', motorVolume: '引擎与换挡', wallVolume: '光墙', hitVolume: '碰撞与爆炸', cueVolume: '比赛与技能提示' }
export type Volumes = Record<keyof typeof VOLUMES, number>
const TOUCH_DEFAULTS: Record<TouchAction, TouchPosition> = {
  steer: { x: 12, y: 81, size: 110 }, throttle: { x: 90, y: 79, size: 75 },
  brake: { x: 77, y: 88.5, size: 62 }, view: { x: 91, y: 52, size: 52 }, rear: { x: 81, y: 61, size: 57 },
  skill: { x: 71, y: 69, size: 54 },
}
export type MusicPreferences = Soundtrack & { backgroundEnabled: boolean; victoryEnabled: boolean }
export type Preferences = Volumes & MusicPreferences & {
  keys: Record<Action, string[]>; pad: Record<Action, string>; padMenu: Record<MenuAction, string>; padDevice: string; auto: boolean;
  deadzone: number; mouseSensitivity: number; padLookSensitivity: number;
  name: string; color: number; preset: 'auto' | 'low' | 'medium' | 'high' | 'custom';
  graphics: Graphics; touchMode: 'joystick' | 'drag' | 'gyro'; opacity: number;
  gyroSensitivity: number; gyroDeadzone: number; dragSensitivity: number; touchLookSensitivity: number;
  positions: Record<TouchAction, TouchPosition>
}
export function defaults(): Preferences {
  return { keys: structuredClone(DEFAULT_KEYS), pad: { ...DEFAULT_PAD }, padMenu: { ...DEFAULT_PAD_MENU }, padDevice: '', auto: false, volume: .55,
    musicVolume: .45, motorVolume: 1, wallVolume: 1, hitVolume: 1, cueVolume: 1,
    background: [], victory: [], backgroundEnabled: true, victoryEnabled: true,
    deadzone: .18, mouseSensitivity: 1, padLookSensitivity: 1, name: '车手', color: 0, preset: 'auto', graphics: { ...QUALITY.medium, dynamic: true, fps: 0,
      shake: true, reduceFlash: false, backend: 'webgpu', hdr: 'auto' }, touchMode: 'joystick', opacity: .76,
    gyroSensitivity: 1, gyroDeadzone: 3, dragSensitivity: 1, touchLookSensitivity: 1, positions: structuredClone(TOUCH_DEFAULTS) }
}
const STORE = 'deadline/preferences/v1'
export function readPreferences(): Preferences {
  const prefs = defaults()
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Partial<Preferences>
    Object.assign(prefs, readSoundtrack(saved))
    if (typeof saved.backgroundEnabled === 'boolean') prefs.backgroundEnabled = saved.backgroundEnabled
    if (typeof saved.victoryEnabled === 'boolean') prefs.victoryEnabled = saved.victoryEnabled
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
    const ranges = { opacity: [.15, 1], deadzone: [0, .6], mouseSensitivity: [.1, 3], padLookSensitivity: [0, 3],
      touchLookSensitivity: [.1, 3], gyroSensitivity: [.3, 3], gyroDeadzone: [0, 15], dragSensitivity: [.3, 2.5] } as const
    for (const key of Object.keys(ranges) as (keyof typeof ranges)[]) {
      const [min, max] = ranges[key]
      prefs[key] = number(saved[key], prefs[key], min, max)
    }
    const g = saved.graphics
    if (g) {
      if (g.backend === 'webgl' || g.backend === 'webgpu') prefs.graphics.backend = g.backend
      if (g.hdr === 'off') prefs.graphics.hdr = 'off'
      prefs.graphics.fps = Math.round(number(g.fps, 0, 0, 1000))
      prefs.graphics.scale = number(g.scale, prefs.graphics.scale, .5, 1.75)
      for (const key of ['bloom', 'shadows', 'particles', 'dynamic', 'shake', 'reduceFlash'] as const) {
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
    'a2-': '右摇杆 ←', 'a2+': '右摇杆 →', 'a3-': '右摇杆 ↑', 'a3+': '右摇杆 ↓',
    b4: 'LB／L1', b5: 'RB／R1', b12: '十字键 ↑', b13: '十字键 ↓', b14: '十字键 ←', b15: '十字键 →' }
  return names[code] ?? (code.startsWith('b') ? '按钮 ' + code.slice(1) : '轴 ' + code.slice(1))
}
const SPECTATOR_BUTTONS = new Map([
  ['b4', -1], ['b5', 1], // LB / RB
  ['b6', -1], ['b7', 1], // LT / RT
  ['b14', -1], ['b15', 1], // D-pad left / right
])
export class Controls {
  private keys = new Set<string>()
  private touch = new Map<number, { action: TouchAction; node: HTMLElement; x: number; range: number }>()
  private steeringPointer?: number
  private layoutDirty = false
  private turn = 0
  private keySteer = 0
  private heldPadView = false
  private padLookReady = false
  private heldPadSkill = false
  private spectatorHeld?: Set<string>
  private skillPress = false
  private suspended = false
  private drivingPad = ''
  private waitForPadRelease = false
  seq = 0
  first = false
  enabled = false
  editing = false
  onSpectatorStep?: (step: number) => void
  get spectating() { return !!this.onSpectatorStep }
  capture?: (event: KeyboardEvent) => void
  constructor(
    public preferences: Preferences,
    private overlay: HTMLElement,
    private onSave: () => void,
    private onDriveTouch: () => void,
    private gyro: GyroSteering,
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
      if (this.onSpectatorStep && !event.altKey && !event.ctrlKey && !event.metaKey) {
        // Arrows stay available even when rebound to a different driving action.
        const key = event.code || event.key
        const step = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1
          : preferences.keys.left.includes(key) ? -1 : preferences.keys.right.includes(key) ? 1 : 0
        if (step) {
          event.preventDefault()
          if (!event.repeat) this.onSpectatorStep(step)
          return
        }
      }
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
      gyro.recenter()
    })
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) interrupt()
      gyro.recenter()
    })
    const rotate = () => {
      this.clearTouch()
      gyro.recenter(true)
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
    this.padLookReady = false
    this.skillPress = false
    this.heldPadSkill = true
    this.spectatorHeld = undefined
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
  releaseGamepad() {
    this.waitForPadRelease = true
    this.padLookReady = false
    this.spectatorHeld = undefined
  }
  refreshTouchMode() {
    const mode = this.preferences.touchMode
    this.overlay.dataset.mode = mode === 'gyro' && !this.gyro.ready ? 'joystick' : mode
  }
  build() {
    this.clearTouch()
    this.overlay.replaceChildren()
    this.overlay.classList.toggle('editing', this.editing)
    this.refreshTouchMode()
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
  private samplePad(pad = getPad(this.preferences.padDevice)) {
    const device = pad ? padDeviceKey(pad) : ''
    if (device !== this.drivingPad) {
      this.drivingPad = device
      this.releaseGamepad()
    }
    if (this.waitForPadRelease) {
      const { pad: bindings, deadzone } = this.preferences
      this.waitForPadRelease = Object.values(bindings).some(code => {
        if (this.spectating && (SPECTATOR_BUTTONS.has(code) || code === bindings.left || code === bindings.right)) return false
        return analog(pad, code, deadzone) > .05
      })
      if (this.waitForPadRelease) return undefined
    }
    return pad
  }
  private padValue(action: Action, pad: Gamepad | undefined) {
    const code = this.preferences.pad[action]
    if (this.spectating && SPECTATOR_BUTTONS.has(code)) return 0
    const value = analog(pad, code, this.preferences.deadzone)
    // A spectator press spanning a respawn shouldn't brake or steer the bike.
    if (!this.spectating && this.spectatorHeld?.has(code)) {
      if (value < .25) this.spectatorHeld.delete(code)
      return 0
    }
    return value
  }
  private state(action: Action, pad: Gamepad | undefined) {
    for (const key of this.preferences.keys[action]) if (this.keys.has(key)) return 1
    for (const touch of this.touch.values()) if (touch.action === action) return 1
    return this.padValue(action, pad)
  }
  private updatePadView(pad: Gamepad | undefined) {
    const view = this.padValue('view', pad) > .5
    if (view && !this.heldPadView) this.first = !this.first
    this.heldPadView = view
  }
  sampleCamera(dt: number, rotate: (yaw: number, pitch: number) => void) {
    if (!this.acceptsInput()) return false
    const pad = this.samplePad()
    this.updatePadView(pad)
    const rear = this.state('rear', pad) > .5
    const { deadzone, padLookSensitivity } = this.preferences
    if (!pad || pad.axes.length < 4 || rear || !padLookSensitivity) {
      this.padLookReady = false
      return rear
    }
    const x = this.lookAxis(pad, 2), y = this.lookAxis(pad, 3)
    const radius = Math.hypot(x, y)
    // Wait for neutral after a menu, reconnect or rear view, without blocking driving.
    if (!this.padLookReady) this.padLookReady = radius <= Math.max(deadzone, .05)
    else if (radius > deadzone) {
      const strength = (Math.min(1, radius) - deadzone) / (1 - deadzone)
      const step = dt * padLookSensitivity * strength / radius
      rotate(x * step * CAMERA.stickYawRate, -y * step * CAMERA.stickPitchRate)
    }
    return rear
  }
  private lookAxis(pad: Gamepad, index: 2 | 3) {
    const value = pad.axes[index]
    if (!value) return 0
    // A custom driving or pause binding owns the whole axis.
    const axis = index === 2 ? 'a2' : 'a3'
    const { pad: bindings, padMenu } = this.preferences
    if (padMenu.pause.startsWith(axis)) return 0
    for (const action in bindings) if (bindings[action as Action].startsWith(axis)) return 0
    return value
  }
  spectatorStep(selected: Gamepad | undefined) {
    if (!this.acceptsInput()) return 0
    const pad = this.samplePad(selected)
    if (!pad) return 0
    const { pad: bindings, deadzone } = this.preferences
    // Ignore controls held at elimination, but let each other button work
    // independently. A partial trigger release must not count as a new press.
    const initial = !this.spectatorHeld
    const held = this.spectatorHeld ??= new Set<string>()
    const pressed = (code: string) => {
      const value = analog(pad, code, deadzone)
      if (value < .25) held.delete(code)
      else if (initial) held.add(code)
      else if (!held.has(code) && value >= (code.startsWith('a') ? .68 : .55)) {
        held.add(code)
        return true
      }
      return false
    }
    let step = 0
    for (const [code, direction] of SPECTATOR_BUTTONS) if (pressed(code)) step += direction
    if (pressed(bindings.left)) step--
    if (pressed(bindings.right)) step++
    return Math.sign(step)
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
      : this.padValue('right', pad) - this.padValue('left', pad)
    if (!turn && !keyRight && !keyLeft) {
      turn = this.preferences.touchMode === 'gyro' && this.gyro.ready
        ? this.gyro.steer(this.preferences.gyroDeadzone, this.preferences.gyroSensitivity) : this.turn
      if (!turn) turn = this.keySteer
    }
    const heldPadSkill = this.padValue('skill', pad) > .5
    const activate = this.skillPress || (heldPadSkill && !this.heldPadSkill)
    this.skillPress = false
    this.heldPadSkill = heldPadSkill
    return { steer: turn, throttle: this.state('throttle', pad), brake: this.state('brake', pad), auto: this.preferences.auto, seq: this.seq,
      ...(activate ? { ability: 'activate' } : {}) }
  }
}

