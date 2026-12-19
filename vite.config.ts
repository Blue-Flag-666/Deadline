import { defineConfig } from 'vite'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

function buildHash() {
  const sha = process.env.WORKERS_CI_COMMIT_SHA?.trim()
  if (sha && /^[0-9a-f]{7,64}$/i.test(sha)) return sha.slice(0, 7).toLowerCase()
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).slice(0, 7)
  } catch {
    return 'dev'
  }
}

export default defineConfig({
    base: './',
    define: { 'import.meta.env.VITE_BUILD_HASH': JSON.stringify(buildHash()) },
    build: { chunkSizeWarningLimit: 1200, target: 'es2022' },
    plugins: [{
      name: 'deadline-offline',
      generateBundle(_, bundle) {
        const publicDir = resolve('public')
        const publicFiles = existsSync(publicDir) ? readdirSync(publicDir, { recursive: true, withFileTypes: true })
          .filter(item => item.isFile()).map(item => resolve(item.parentPath, item.name).slice(publicDir.length + 1).replaceAll('\\', '/')) : []
        const assets = [...Object.keys(bundle), ...publicFiles]
        if (!assets.includes('index.html')) assets.push('index.html')
        const worker = `
const BASE = new URL(self.registration.scope).pathname
const FILES = new Set(${JSON.stringify(assets)}.map(path => BASE + path))
const CACHE_PREFIX = BASE === '/' ? 'deadline-' : 'deadline@' + BASE + ':'
const CACHE = CACHE_PREFIX + VERSION
async function previousCaches() {
  const keys = await caches.keys()
  return keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE)
}
async function findResource(request, path) {
  const current = await caches.match(request, { cacheName: CACHE })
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
self.addEventListener('install', event => event.waitUntil(caches.open(CACHE)
  .then(cache => cache.addAll([...FILES])).then(() => self.skipWaiting())))
self.addEventListener('activate', event => event.waitUntil(previousCaches()
  .then(keys => Promise.all(keys.slice(0, -1).map(key => caches.delete(key))))
  .then(() => self.clients.claim())))
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || url.origin !== location.origin || !url.pathname.startsWith(BASE) || url.pathname.startsWith(BASE + 'api/')) return
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => caches.match(BASE + 'index.html', { cacheName: CACHE })))
  } else if (FILES.has(url.pathname) || url.pathname.startsWith(BASE + 'assets/')) {
    event.respondWith(findResource(event.request, url.pathname))
  }
})
`
        const version = createHash('sha256').update(worker)
        for (const file of publicFiles) version.update(readFileSync(resolve(publicDir, file)))
        this.emitFile({ type: 'asset', fileName: 'sw.js', source: `const VERSION = ${JSON.stringify(version.digest('hex').slice(0, 12))}\n${worker}` })
      },
    }],
})

