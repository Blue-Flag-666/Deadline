import { MAX_BACKGROUND, MAX_VICTORY, WIN_SECONDS, readSoundtrack, shareableMusic, type Song, type Soundtrack, type Victory } from '../shared/soundtrack.ts'

export type MusicItem = Song | (Song & Victory)
export const MUSIC_HASH = '#music='
export const MUSIC_CODE_LIMIT = 100000
const prefix = 'DL1-'

export function hasMusic(list: Soundtrack, song: MusicItem) {
  return 'start' in song
    ? list.victory.some(clip => clip.url === song.url && clip.start === song.start &&
      (clip.seconds ?? WIN_SECONDS) === (song.seconds ?? WIN_SECONDS))
    : list.background.some(track => track.url === song.url)
}

// Share only the accepted song fields. Never include other preferences or room data.
function publicSongs(value: Partial<Soundtrack>, origin: string) {
  if (!Array.isArray(value?.background) || !Array.isArray(value.victory)
    || value.background.length > MAX_BACKGROUND || value.victory.length > MAX_VICTORY) return
  const clean = readSoundtrack(value)
  if (clean.background.length !== value.background.length || clean.victory.length !== value.victory.length) return
  const result: Soundtrack = { background: [], victory: [] }
  const items: MusicItem[] = [...clean.background, ...clean.victory]
  for (const song of items) {
    if (!shareableMusic(song.url, origin)) return
    if (hasMusic(result, song)) continue
    if ('start' in song) result.victory.push(song)
    else result.background.push(song)
  }
  return result.background.length || result.victory.length ? result : undefined
}

export function musicCode(songs: Soundtrack, origin: string) {
  const clean = publicSongs(songs, origin)
  if (!clean) return
  const bytes = new TextEncoder().encode(JSON.stringify(clean))
  const base64 = btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))
  return prefix + base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function musicShareLink(code: string, root: URL) {
  // The fragment is handled in the browser. Drop room invitations and server addresses.
  const link = new URL('./', root)
  link.hash = MUSIC_HASH + code
  return link.href
}

export function readMusicCode(input: string, origin: string): Soundtrack | undefined {
  if (input.length > MUSIC_CODE_LIMIT) return
  try {
    let code = input.trim()
    if (/^https?:\/\//i.test(code)) {
      const hash = new URL(code).hash
      if (!hash.startsWith(MUSIC_HASH)) return
      code = hash.slice(MUSIC_HASH.length)
    }
    if (!code.startsWith(prefix)) return
    const payload = code.slice(prefix.length)
    if (!/^[A-Za-z0-9_-]+$/.test(payload)) return
    const binary = atob(payload.replace(/-/g, '+').replace(/_/g, '/'))
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0))
    return publicSongs(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), origin)
  } catch { return }
}
