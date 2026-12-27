import { siteRoot } from './site.ts'

const build = import.meta.env.VITE_BUILD_HASH

async function deployedBuild() {
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 2000)
  try {
    const response = await fetch(new URL('version.json', siteRoot), {
      cache: 'no-store', signal: controller.signal, redirect: 'error',
    })
    if (!response.ok) return
    const data = await response.json()
    if (typeof data?.build === 'string' && /^[a-f0-9]{7}$/.test(data.build)) return data.build
  } catch { /* Offline play and private servers don't require the update service. */ }
  finally { clearTimeout(timeout) }
}

// Let the new cache take over before reloading. Storage limits or a slow
// download must not prevent the network version from starting.
async function updateCache() {
  if (!navigator.serviceWorker?.controller) return
  const registration = await navigator.serviceWorker.getRegistration(siteRoot.href)
  if (registration?.scope !== siteRoot.href) return
  if (!registration.installing) await registration.update()
  const worker = registration.installing ?? registration.waiting
  if (!worker) return
  await new Promise<void>(resolve => {
    worker.addEventListener('statechange', () => {
      if (worker.state === 'activated' || worker.state === 'redundant') resolve()
    })
  })
}

export function watchUpdates(screen: () => 'home' | 'setup' | 'busy', readSetup: () => unknown) {
  const buttons = document.querySelectorAll<HTMLButtonElement>('[data-update]')
  let pending: Promise<boolean> | undefined
  let latest = ''
  let updating = false
  let checkedAt = -Infinity

  function showUpdate() {
    for (const button of buttons) {
      button.hidden = !latest
      button.disabled = updating
      button.textContent = updating ? '正在更新…' : '更新至 ' + latest
    }
  }

  async function reload(manual: boolean) {
    if (!latest || updating || !navigator.onLine || screen() === 'busy') return
    // A stale proxy or staggered rollout must not trap this tab in a reload loop.
    if (!manual && history.state?.deadlineUpdate === latest) return
    updating = true
    showUpdate()
    const target = latest
    await Promise.race([updateCache().catch(() => {}), new Promise(resolve => setTimeout(resolve, 8000))])
    // The player may have opened settings, started a race or reconnected meanwhile.
    const current = screen()
    if (target === latest && !document.hidden && navigator.onLine &&
        (current === 'home' || (manual && current === 'setup'))) {
      const deadlineSetup = current === 'setup' ? readSetup() : undefined
      history.replaceState({ ...history.state, deadlineUpdate: target, deadlineSetup }, '')
      location.reload()
      return
    }
    updating = false
    showUpdate()
  }

  async function probe() {
    const remote = await deployedBuild()
    checkedAt = performance.now()
    latest = remote && remote !== build ? remote : ''
    showUpdate()
    if (latest && screen() === 'home') void reload(false)
    return !!latest
  }

  function check() {
    if (!import.meta.env.PROD || build === 'dev' || document.hidden || !navigator.onLine || screen() === 'busy') return false
    return pending ??= probe().finally(() => { pending = undefined })
  }

  if (import.meta.env.PROD) {
    for (const button of buttons) button.onclick = () => void reload(true)
    window.addEventListener('online', check)
    window.addEventListener('offline', () => { latest = ''; showUpdate() })
    window.addEventListener('pageshow', event => { if (event.persisted) void check() })
    document.addEventListener('visibilitychange', check)
    window.setInterval(check, 120_000)
    void check()
  }
  return {
    check,
    beforeStart(solo: boolean) {
      // Use a recent result for solo play, but always check before opening a connection.
      if (solo && !pending && !latest && performance.now() - checkedAt < 15_000) return false
      return check()
    },
  }
}
