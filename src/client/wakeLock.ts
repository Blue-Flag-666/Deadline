export type WakeState = 'off' | 'available' | 'held' | 'unavailable'

export class MatchWakeLock {
  private active = false
  private enabled = true
  private pending = false
  private lock?: WakeLockSentinel

  constructor(private onState: (state: WakeState) => void) {
    document.addEventListener('visibilitychange', () => void this.sync())
    window.addEventListener('focus', () => void this.sync())
  }

  setActive(active: boolean) {
    this.active = active
    void this.sync()
  }

  toggle() {
    this.enabled = !this.lock || this.lock.released
    void this.sync()
  }

  private wanted() {
    return this.active && this.enabled && !document.hidden
  }

  private async sync() {
    if (!this.wanted()) {
      const lock = this.lock
      this.lock = undefined
      this.onState('off')
      await lock?.release().catch(() => {})
      return
    }
    if (!window.isSecureContext || !navigator.wakeLock) {
      this.onState('unavailable')
      return
    }
    if (this.pending || (this.lock && !this.lock.released)) return
    this.pending = true
    try {
      const lock = await navigator.wakeLock.request('screen')
      if (!this.wanted()) {
        await lock.release()
        return
      }
      if (lock.released) {
        this.onState('available')
        return
      }
      this.lock = lock
      this.onState('held')
      lock.addEventListener('release', () => {
        if (this.lock !== lock) return
        this.lock = undefined
        this.onState(this.wanted() ? 'available' : 'off')
      }, { once: true })
    } catch {
      this.onState(this.wanted() ? 'available' : 'off')
    } finally {
      this.pending = false
    }
  }
}
