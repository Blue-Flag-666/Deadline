export const WIN_SECONDS = 7.5
export const MIN_WIN_SECONDS = .1
export const MUSIC_FADE = 1.5
export const WIN_DELAY = MUSIC_FADE - .5
export const WIN_FADE = .85
export const MAX_BACKGROUND = 10
export const MAX_VICTORY = 5
export const MUSIC_NAME_LENGTH = 64

// Missing seconds denotes the original full-length clip. Song.duration
// always describes the source track, not the selected part.
export type Victory = { url: string; start: number; seconds?: number; name?: string }
export type Song = { url: string; duration: number; name?: string }
export type Soundtrack = { background: Song[]; victory: (Song & Victory)[] }

export function musicUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 4096 || !/^https?:\/\//i.test(value.trim())) return
  try {
    const url = new URL(value.trim())
    if (url.username || url.password) return
    url.hash = '' // The game controls the playhead, including media fragments.
    if (url.href.length <= 4096) return url.href
  } catch { /* incomplete or malformed link */ }
}

// A peer must not be able to point the player's browser at a local service.
// Same-site audio files also work on a local development server.
export function shareableMusic(value: unknown, origin: string) {
  const href = musicUrl(value)
  if (!href) return false
  const { hostname, pathname, protocol, origin: source } = new URL(href)
  if (source === origin && /\.(mp3|m4a|aac|ogg|opus|flac|wav|webm)$/i.test(pathname)) return true
  const host = hostname.replace(/\.$/, '')
  if (protocol !== 'https:' || !host.includes('.') || host.includes(':')
    || /\.(localhost|local|internal|lan|home|test|invalid)$/i.test(host)) return false
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return true
  const [a, b] = host.split('.').map(Number)
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128)
    || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168))
}

function songName(name: unknown) {
  return typeof name === 'string' ? name.trim().slice(0, MUSIC_NAME_LENGTH) : ''
}

export function victoryClip(value: unknown): Victory | undefined {
  const clip = value as Partial<Victory> | null
  const url = musicUrl(clip?.url)
  const seconds = clip?.seconds === undefined ? WIN_SECONDS : clip.seconds
  if (!url || typeof clip?.start !== 'number' || !Number.isFinite(clip.start)
    || !Number.isFinite(seconds) || seconds < MIN_WIN_SECONDS || seconds > WIN_SECONDS
    || clip.start < 0 || clip.start > 86400 - seconds) return
  const start = Math.round(clip.start * 1000) / 1000
  const name = songName(clip.name)
  return { url, start, ...(seconds === WIN_SECONDS ? {} : { seconds }), ...(name && { name }) }
}

export function readSong(value: unknown): Song | undefined {
  const s = value as Song | undefined
  const url = musicUrl(s?.url)
  if (!s || !url || !Number.isFinite(s.duration) || s.duration <= 0 || s.duration > 86400) return
  const name = songName(s.name)
  return name ? { url, duration: s.duration, name } : { url, duration: s.duration }
}

// Older saves and clients send a single song or clip.
function entries(value: unknown, max: number): unknown[] {
  return Array.isArray(value) ? value.slice(0, max) : [value]
}

export function victoryClips(value: unknown): Victory[] {
  return entries(value, MAX_VICTORY).map(victoryClip).filter((clip): clip is Victory => !!clip)
}

export function readSoundtrack(saved: { background?: unknown; victory?: unknown }): Soundtrack {
  const background = entries(saved.background, MAX_BACKGROUND).map(readSong).filter((song): song is Song => !!song)
  const victory = entries(saved.victory, MAX_VICTORY).flatMap(value => {
    const song = readSong(value), clip = victoryClip(value)
    return song && clip && clip.start + (clip.seconds ?? WIN_SECONDS) <= song.duration + 1e-6 ? [{ ...song, ...clip }] : []
  })
  return { background, victory }
}
