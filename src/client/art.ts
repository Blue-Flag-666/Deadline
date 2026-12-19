import { siteRoot } from './site.ts'

type Explosion = { sparks: number; smoke: number; duration: number; speed: number; ringSize: number; flash: number; shake: number;
  color: string | null; smokeColor: string; sound: string | null }
type Art = { version: 1; bike: string | null; driver?: string | null; arenas: Record<string, string | null>; engineAudio: string | null;
  theme: { floor: string; rail: string; trim: string; fog: string }; explosion: Explosion }
const builtin: Art = { version: 1, bike: new URL('art/models/vector.glb', siteRoot).pathname,
  driver: new URL('art/models/rider.glb', siteRoot).pathname, arenas: {}, engineAudio: null,
  theme: { floor: '#0c1724', rail: '#193245', trim: '#39748a', fog: '#060c19' },
  explosion: { sparks: 30, smoke: 8, duration: .85, speed: 13, ringSize: 14, flash: .65, shake: .22,
    color: null, smokeColor: '#526d83', sound: null } }
function assetPath(url: string | null) {
  return url?.startsWith('/art/') ? new URL(url.slice(1), siteRoot).pathname : url
}
export async function loadArt(): Promise<Art> {
  try {
    const response = await fetch(new URL('art/manifest.json', siteRoot))
    if (!response.ok) return builtin
    const data = await response.json() as Art
    if (data.version !== 1) throw new Error('资源清单版本无效')
    const explosion = { ...builtin.explosion, ...data.explosion }
    for (const key of ['sparks', 'smoke', 'duration', 'speed', 'ringSize', 'flash', 'shake'] as const) {
      if (!Number.isFinite(explosion[key]) || explosion[key] < 0) explosion[key] = builtin.explosion[key]
    }
    explosion.sparks = Math.min(150, Math.round(explosion.sparks))
    explosion.smoke = Math.min(24, Math.round(explosion.smoke))
    explosion.duration = Math.max(.1, Math.min(12, explosion.duration))
    if (explosion.color && !/^#[0-9a-f]{6}$/i.test(explosion.color)) explosion.color = null
    if (!/^#[0-9a-f]{6}$/i.test(explosion.smokeColor)) explosion.smokeColor = builtin.explosion.smokeColor
    return { ...builtin, ...data, bike: data.bike === undefined ? builtin.bike : assetPath(data.bike),
      driver: data.driver === undefined ? builtin.driver : assetPath(data.driver),
      engineAudio: assetPath(data.engineAudio),
      arenas: Object.fromEntries(Object.entries(data.arenas ?? {}).map(([id, url]) => [id, assetPath(url)])),
      theme: { ...builtin.theme, ...data.theme }, explosion: { ...explosion, sound: assetPath(explosion.sound) } }
  } catch (error) { console.warn(error); return builtin }
}
export type { Art }

