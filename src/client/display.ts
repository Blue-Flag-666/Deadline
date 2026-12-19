import { siteRoot } from './site.ts'

const workerUrl = new URL('sw.js', siteRoot)
const canCache = import.meta.env.PROD && window.isSecureContext && 'serviceWorker' in navigator
let offlineStatus = canCache ? '正在准备离线单机' : '离线缓存不可用'

export function refreshDisplay() {
  const size = document.getElementById('display-size')
  if (!size) return
  const surface = document.getElementById('world') as HTMLCanvasElement
  const backend = surface.dataset.runtime?.split(' · ')[0]
  size.textContent = backend ? `${backend} · ${surface.width} × ${surface.height}` : '正在加载竞技场'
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
