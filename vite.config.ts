import { defineConfig } from 'vite'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { brotliCompressSync, constants } from 'node:zlib'

function buildHash() {
  const sha = process.env.WORKERS_CI_COMMIT_SHA?.trim()
  if (sha && /^[0-9a-f]{7,64}$/i.test(sha)) return sha.slice(0, 7).toLowerCase()
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).slice(0, 7)
  } catch {
    return 'dev'
  }
}

const chunks = new Map<string, string>()
const build = buildHash()

export default defineConfig({
    base: './',
    define: { 'import.meta.env.VITE_BUILD_HASH': JSON.stringify(build) },
    build: {
      target: 'es2022',
      chunkSizeWarningLimit: 1200,
      rollupOptions: {
        output: {
          onlyExplicitManualChunks: true,
          manualChunks(id, { getModuleIds, getModuleInfo }) {
            // Otherwise Vite imports the preload helper from the build-specific app entry,
            // changing the engine's content hash on every unrelated UI update.
            if (id.includes('vite/preload-helper')) return 'preload'
            if (id.endsWith('/src/client/models.ts')) return 'glb'
            if (!id.includes('/@babylonjs/')) return
            // Keep static dependencies (including shader registration) with the first pack that needs them.
            // Dynamic imports below each root can then load together without introducing cycles.
            if (!chunks.size) {
              const ids = [...getModuleIds()]
              const pack = (name: string, roots: RegExp) => {
                const queue = new Set(ids.filter(key => roots.test(key)))
                for (const key of queue) {
                  if (chunks.has(key)) continue
                  chunks.set(key, name)
                  for (const dep of getModuleInfo(key)?.importedIds ?? []) queue.add(dep)
                }
              }
              pack('babylon', /\/src\/client\/render\.ts$/)
              pack('glb', /\/(src\/client\/models\.ts|pbrMaterial\.js|pbrMaterialLoadingAdapter\.js|ExtrasAsMetadata\.js)$/)
              pack('webgpu', /\/Engines\/(webgpuEngine|WebGPU\/Extensions\/index)\.js$/)
            }
            if (chunks.has(id)) return chunks.get(id)
            if (id.includes('/@babylonjs/core/Shaders/')) return 'glsl'
            if (id.includes('/@babylonjs/core/ShadersWGSL/')) return 'wgsl'
            return 'babylon-optional'
          },
        },
      },
    },
    plugins: [{
      name: 'deadline-offline',
      buildStart() { chunks.clear() },
      generateBundle(_, bundle) {
        const publicDir = resolve('public')
        const publicFiles = existsSync(publicDir) ? readdirSync(publicDir, { recursive: true, withFileTypes: true })
          .filter(item => item.isFile()).map(item => resolve(item.parentPath, item.name).slice(publicDir.length + 1).replaceAll('\\', '/')) : []
        const assets = [...Object.keys(bundle), ...publicFiles]
        if (!assets.includes('index.html')) assets.push('index.html')
        // Only the live deployment can answer this probe. Never precache it.
        this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build }) })
        const version = createHash('sha256')
        const integrity: Record<string, string> = {}
        for (const file of publicFiles) {
          const data = readFileSync(resolve(publicDir, file))
          version.update(data)
          if (!file.endsWith('.glb')) continue
          // Verify decoded bytes before replacing a working offline installation.
          integrity[file] = 'sha256-' + createHash('sha256').update(data).digest('base64')
          this.emitFile({ type: 'asset', fileName: file + '.br',
            source: brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 8 } }) })
        }
        const worker = `
const BASE = new URL(self.registration.scope).pathname
const FILES = new Set(${JSON.stringify(assets)}.map(path => BASE + path))
const MODELS = ${JSON.stringify(integrity)}
const CACHE_PREFIX = BASE === '/' ? 'deadline-' : 'deadline@' + BASE + ':'
const CACHE = CACHE_PREFIX + VERSION
async function previousCaches() {
  const keys = await caches.keys()
  return keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE)
}
async function findResource(request, path) {
  const current = await caches.match(request, { cacheName: CACHE })
  // Cache Storage keeps the full track. Serve the requested bytes so the
  // editor and shared victory previews can seek in the offline copy.
  if (current && path.startsWith(BASE + 'art/audio/')) {
    const range = /^bytes=([0-9]+)-([0-9]*)$/i.exec(request.headers.get('Range') || '')
    if (range) {
      const file = await current.blob()
      const first = Number(range[1])
      const last = Math.min(file.size - 1, range[2] ? Number(range[2]) : file.size - 1)
      if (first > last) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + file.size } })
      return new Response(file.slice(first, last + 1, file.type), { status: 206, headers: {
        'Accept-Ranges': 'bytes',
        'Content-Range': 'bytes ' + first + '-' + last + '/' + file.size,
        'Content-Length': String(last - first + 1),
      } })
    }
  }
  if (current) return current
  // A page opened before an update may still request an older hashed chunk.
  if (path.startsWith(BASE + 'assets/')) {
    const previous = (await previousCaches()).at(-1)
    if (previous) {
      const cached = await caches.match(request, { cacheName: previous })
      if (cached) return cached
    }
  }
  return fetch(request)
}
async function install() {
  const cache = await caches.open(CACHE)
  const requests = Array.from(FILES, path => {
    const integrity = MODELS[path.slice(BASE.length)]
    return path.startsWith(BASE + 'assets/') ? path : new Request(path, { integrity, cache: 'no-cache' })
  })
  try {
    await cache.addAll(requests)
  } catch (error) {
    // An empty cache must not displace the last playable build on the next update.
    if (!(await cache.match(BASE + 'index.html'))) await caches.delete(CACHE)
    throw error
  }
  await self.skipWaiting()
}
self.addEventListener('install', event => event.waitUntil(install()))
self.addEventListener('activate', event => event.waitUntil(previousCaches()
  .then(keys => Promise.all(keys.slice(0, -1).map(key => caches.delete(key))))
  .then(() => self.clients.claim())))
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || url.origin !== location.origin || !url.pathname.startsWith(BASE) || url.pathname.startsWith(BASE + 'api/')) return
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request, { cache: 'no-cache' }).catch(() => caches.match(BASE + 'index.html', { cacheName: CACHE })))
  } else if (FILES.has(url.pathname) || url.pathname.startsWith(BASE + 'assets/')) {
    event.respondWith(findResource(event.request, url.pathname))
  }
})
`
        version.update(worker)
        this.emitFile({ type: 'asset', fileName: 'sw.js', source: `const VERSION = ${JSON.stringify(version.digest('hex').slice(0, 12))}\n${worker}` })
      },
    }],
})

