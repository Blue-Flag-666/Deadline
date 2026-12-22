import { analog, padDeviceKey } from './input.ts'
import type { Preferences } from './input.ts'
import { clamp } from '../shared/physics.ts'

function menuControls(scope: HTMLElement) {
  return Array.from(scope.querySelectorAll<HTMLElement>('button, input, select, a[href], summary'))
    // Chromium can report non-empty rectangles for controls inside a closed disclosure.
    .filter(element => !element.closest('details:not([open]) > :not(summary)')
      && !element.matches(':disabled,[type=hidden],[tabindex="-1"],input[type=radio]:not(:checked)')
      && element.getClientRects().length)
}

function currentMenuControl(controls: HTMLElement[]) {
  return controls.find(control => control === document.activeElement)
    ?? controls.find(control => control.hasAttribute('data-menu-highlight'))
}

function nextControl(controls: HTMLElement[], active: HTMLElement, step: number) {
  return controls[(controls.indexOf(active) + step + controls.length) % controls.length]
}

function canConfirm(control: HTMLElement) {
  return !(control instanceof HTMLSelectElement)
    && !(control instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit'].includes(control.type))
}

export function stepMenuInput(input: HTMLInputElement, direction: number) {
  if (input.disabled || input.readOnly) return
  if (input.step === 'any') {
    const min = Number(input.min), max = Number(input.max)
    const current = Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : min
    const next = current + direction * Number(input.dataset.padStep)
    input.valueAsNumber = clamp(Number(next.toPrecision(14)), min, max)
  } else if (direction > 0) input.stepUp()
  else input.stepDown()
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

export function navigateMenuByKey(event: KeyboardEvent, scope: HTMLElement) {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const key = event.key
  const horizontal = key === 'ArrowLeft' || key === 'ArrowRight'
  const vertical = key === 'ArrowUp' || key === 'ArrowDown'
  const confirm = key === 'Enter' || key === ' '
  if (!horizontal && !vertical && !confirm) return

  const controls = menuControls(scope)
  const current = currentMenuControl(controls)
  const active = current ?? controls[0]
  if (!active || (confirm && !canConfirm(active))) return
  if (horizontal && (current instanceof HTMLSelectElement || (current instanceof HTMLInputElement && (current.type === 'radio' || !canConfirm(current))))) return

  event.preventDefault()
  if (confirm) {
    if (event.repeat) return
    if (active !== document.activeElement) active.focus()
    active.click()
  } else {
    const step = key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 1
    const target = current ? nextControl(controls, current, step) : active
    target.focus()
  }
}

export class MenuPad {
  private device = ''
  private waitForRelease = false
  private held = { confirm: false, back: false, pause: false }
  private direction = ''
  private repeatAt = 0

  poll(pad: Gamepad | undefined, preferences: Preferences, now: number, scope: HTMLElement | null,
    blocked: boolean, back: () => void, pause: () => void) {
    const device = pad ? padDeviceKey(pad) : ''
    const value = (code: string) => analog(pad, code, preferences.deadzone)
    const pressed = { confirm: value(preferences.padMenu.confirm) > .65,
      back: value(preferences.padMenu.back) > .65, pause: value(preferences.padMenu.pause) > .65 }
    const prior = this.held
    this.held = pressed
    if (device !== this.device) {
      this.device = device
      this.waitForRelease = true
    }
    if (blocked || !pad) {
      this.direction = ''
      return
    }
    const stick = pad.mapping === 'standard'
    const direction = (value(preferences.padMenu.up) > .5 || (stick && value('a1-') > .62)) ? 'up'
      : (value(preferences.padMenu.down) > .5 || (stick && value('a1+') > .62)) ? 'down'
        : (value(preferences.padMenu.left) > .5 || (stick && value('a0-') > .62)) ? 'left'
          : (value(preferences.padMenu.right) > .5 || (stick && value('a0+') > .62)) ? 'right' : ''
    if (this.waitForRelease) {
      this.direction = ''
      this.waitForRelease = Boolean(direction || pressed.confirm || pressed.back || pressed.pause)
      return
    }
    if (pressed.pause && !prior.pause) { pause(); return }
    if (!scope) return
    if (pressed.back && !prior.back) { back(); return }
    const nudge = direction !== '' && (direction !== this.direction || now >= this.repeatAt)
    if (nudge) this.repeatAt = now + (direction === this.direction ? 105 : 325)
    this.direction = direction
    if (!nudge && !(pressed.confirm && !prior.confirm)) return
    const controls = menuControls(scope)
    const current = currentMenuControl(controls)
    const active = current ?? controls[0]
    if (!active) return
    const focus = (element: HTMLElement) => { element.dataset.padFocus = ''; element.focus() }
    if (active !== document.activeElement && (!current || !nudge)) { focus(active); if (nudge) return }
    if (active === document.activeElement) active.dataset.padFocus = ''
    if (nudge) {
      const step = direction === 'up' || direction === 'left' ? -1 : 1
      if (direction === 'left' || direction === 'right') {
        if (active instanceof HTMLInputElement && active.type === 'radio') {
          const options = Array.from(scope.querySelectorAll<HTMLInputElement>('input[type=radio]:enabled')).filter(input => input.name === active.name)
          const next = nextControl(options, active, step)
          focus(next)
          next.click()
          return
        }
        if (active instanceof HTMLSelectElement) {
          const options = Array.from(active.options).filter(option => !option.disabled)
          const selected = options.findIndex(option => option.selected)
          const next = options[Math.min(options.length - 1, Math.max(0, selected + step))]
          if (next && active.value !== next.value) {
            active.value = next.value
            active.dispatchEvent(new Event('input', { bubbles: true }))
            if (active.isConnected) active.dispatchEvent(new Event('change', { bubbles: true }))
          }
          return
        }
        if (active instanceof HTMLInputElement && ['range', 'number'].includes(active.type)) {
          stepMenuInput(active, step)
          return
        }
      }
      focus(nextControl(controls, active, step))
    } else if (canConfirm(active)) {
      active.click()
    }
  }
}
