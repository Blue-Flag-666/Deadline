import { siteRoot } from './site.ts'
import { bindHdrTest } from './hdrTest.ts'

const workerUrl = new URL('sw.js', siteRoot)
const canCache = import.meta.env.PROD && window.isSecureContext && 'serviceWorker' in navigator
let offlineStatus = canCache ? '正在准备离线单机' : '离线缓存不可用'

// A narrow desktop window and a touch-enabled laptop should still work normally.
export function bindLandscape(gate: HTMLDialogElement, changed: () => void) {
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    || matchMedia('(pointer: coarse) and (hover: none)').matches
  if (!mobile) return

  const orientation = screen.orientation as (ScreenOrientation & { lock?: (mode: 'landscape') => Promise<void> }) | undefined
  const button = gate.querySelector('button')!
  const hint = gate.querySelector('p')!
  const requestLock = orientation?.lock?.bind(orientation)
  const fullscreen = () => document.documentElement.requestFullscreen({ navigationUI: 'hide' })
  async function lock() {
    if (!requestLock || document.hidden) return
    try { await requestLock('landscape') }
    catch {
      if (document.fullscreenElement) {
        button.hidden = true
        hint.textContent = '请关闭系统方向锁定，再将设备横放'
      }
    }
  }
  function sync() {
    const portrait = innerHeight > innerWidth
    if (portrait === gate.open) return
    if (portrait) gate.showModal()
    else gate.close()
    changed()
  }
  gate.oncancel = event => event.preventDefault()
  button.hidden = !requestLock || !document.fullscreenEnabled
  button.onclick = async () => {
    if (document.fullscreenElement) return lock()
    try { await fullscreen() }
    catch {
      hint.textContent = '浏览器未允许全屏，请关闭系统方向锁定后横放设备'
      button.hidden = true
    }
  }
  // Installed apps can lock at startup. Normal browser tabs often need a
  // user-initiated fullscreen transition first. Respect a later manual exit.
  if (!button.hidden && !matchMedia('(display-mode: standalone)').matches) {
    const enter = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest('#solo,#lan,#join-form button,#match-form [type=submit]')) return
      document.removeEventListener('click', enter, true)
      if (!document.fullscreenElement && !gate.open) void fullscreen().catch(() => {})
    }
    document.addEventListener('click', enter, true)
  }
  document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement) void lock()
    sync()
  })
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { sync(); void lock() }
  })
  window.addEventListener('resize', sync)
  window.addEventListener('pageshow', sync)
  sync()
  void lock()
}

export function refreshDisplay() {
  const size = document.getElementById('display-size')
  if (!size) return
  const surface = document.getElementById('world') as HTMLCanvasElement
  const backend = surface.dataset.runtime?.split(' · ')[0]
  document.querySelector<HTMLButtonElement>('#test-hdr')!.disabled = !backend
  size.textContent = backend ? `${backend} · ${surface.dataset.dynamicRange} · ${surface.width} × ${surface.height}` : '正在加载竞技场'
  if (surface.dataset.runtime?.includes('WebGPU 不可用')) size.textContent += '（WebGPU 不可用）'

  const offline = document.getElementById('offline-state')!
  const ready = canCache && navigator.serviceWorker.controller?.scriptURL === workerUrl.href
  offline.classList.toggle('ready', ready)
  offline.textContent = ready ? '单机离线可用' : offlineStatus
  const button = document.getElementById('fullscreen') as HTMLButtonElement
  button.hidden = !document.fullscreenEnabled
  button.textContent = document.fullscreenElement ? '退出全屏' : '进入全屏'
}

export function bindDisplay(status: (message: string) => void) {
  const button = document.getElementById('fullscreen')
  if (!button) return
  refreshDisplay()
  button.onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen({ navigationUI: 'hide' })
    } catch { status('浏览器未允许切换全屏') }
    refreshDisplay()
  }
  return bindHdrTest(document.getElementById('test-hdr') as HTMLButtonElement)
}

// Wait for the first rendered scene so offline downloads don't delay the start.
export async function prepareOffline() {
  if (!canCache) return
  navigator.serviceWorker.addEventListener('controllerchange', refreshDisplay)
  try {
    const registration = await navigator.serviceWorker.register(workerUrl)
    const installing = registration.installing
    installing?.addEventListener('statechange', () => {
      if (installing.state === 'redundant') {
        offlineStatus = '离线缓存未完成'
        refreshDisplay()
      }
    })
  } catch (error) {
    offlineStatus = '离线缓存不可用'
    refreshDisplay()
    console.warn(error)
  }
}

document.addEventListener('fullscreenchange', refreshDisplay)
