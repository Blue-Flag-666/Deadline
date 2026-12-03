import { createServer } from 'node:http'
import { createServer as createTlsServer } from 'node:https'
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve, sep, extname } from 'node:path'
import { networkInterfaces } from 'node:os'
import { isIP } from 'node:net'
import { WebSocketServer } from 'ws'
import { createRoomRuntime } from '../src/shared/rooms.mjs'
import { SERVER_SHUTDOWN_CLOSE_CODE } from '../src/shared/wire.ts'
import { DEFAULT_ROOM, DEFAULT_RULES, SNAPSHOT_HZ, readRules } from '../src/config/defaults.ts'

const distribution = fileURLToPath(new URL('../dist/', import.meta.url))
const file = process.env.DEADLINE_CONFIG ?? 'deadline.config.json'
const configuration = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
if (process.env.DEADLINE_CONFIG && !existsSync(file)) throw new Error('找不到开服配置')
const rules = readRules(configuration.rules ?? {}, DEFAULT_RULES)
const port = Number(process.env.PORT ?? configuration.port ?? 4173)
const bind = configuration.bind ?? '0.0.0.0'
const tls = configuration.tls
const validPort = number => Number.isInteger(number) && number > 0 && number <= 65535
if (!validPort(port) || (tls && !validPort(tls.port ?? 4443))) throw new Error('端口需要是 1–65535 的整数')
const wildcard = bind === '0.0.0.0' || bind === '::'
function inviteHosts(secure) {
  if (secure && tls.host) return [tls.host]
  if (!wildcard) return [bind]
  const virtual = /vpn|tunnel|virtual|vEthernet|loopback/i
  return [...new Set(Object.entries(networkInterfaces())
    .sort(([a], [b]) => Number(virtual.test(a)) - Number(virtual.test(b)))
    .flatMap(([, entries]) => entries).filter(nic => !nic.internal && nic.family === 'IPv4' && !nic.address.startsWith('169.254.'))
    .map(nic => nic.address))]
}
function inviteUrl(host, port, secure) {
  return (secure ? 'https://' : 'http://') + (isIP(host) === 6 ? '[' + host + ']' : host) + ':' + port
}
if (!existsSync(resolve(distribution, 'index.html'))) throw new Error('请先运行 pnpm build')
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp',
  '.glb': 'model/gltf-binary', '.wasm': 'application/wasm', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.woff2': 'font/woff2' }
const listeners = []
function serve(req, res) {
  let path
  try { path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname) }
  catch { res.writeHead(400).end(); return }
  if (path === '/api/server') {
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'no-store')
    const secure = !!req.socket.encrypted
    const lanUrls = listeners.filter(listener => listener.secure === secure).flatMap(listener =>
      inviteHosts(secure).map(host => inviteUrl(host, listener.port, secure)))
    res.end(JSON.stringify({ roomTransport: 'local', rules, lanUrls }))
    return
  }
  if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405).end(); return }
  if (path === '/') path = '/index.html'
  const asset = resolve(distribution, '.' + path)
  if (!asset.startsWith(resolve(distribution) + sep) || !existsSync(asset) || !statSync(asset).isFile()) {
    res.writeHead(404).end('Not found'); return
  }
  res.setHeader('Content-Type', mime[extname(asset)] ?? 'application/octet-stream')
  res.setHeader('Cache-Control', path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache')
  if (req.method === 'HEAD') res.end()
  else createReadStream(asset).pipe(res)
}
const ws = new WebSocketServer({ noServer: true, maxPayload: 16384, perMessageDeflate: false })
let shuttingDown = false
function listen(server, listenPort, secure) {
  listeners.push({ server, secure, port: listenPort })
  server.on('upgrade', (req, socket, head) => {
    const expected = (secure ? 'https://' : 'http://') + req.headers.host
    if (shuttingDown || req.url !== '/match' || req.headers.origin !== expected) { socket.destroy(); return }
    ws.handleUpgrade(req, socket, head, client => ws.emit('connection', client))
  })
  server.listen(listenPort, bind, () => {
    const hosts = inviteHosts(secure)
    if (wildcard && !(secure && tls.host)) hosts.unshift('localhost')
    for (const host of hosts) console.log(inviteUrl(host, listenPort, secure))
  })
}
let setTimerPrecision = () => {}
if (process.platform === 'win32' && SNAPSHOT_HZ > 60) {
  try {
    const { default: koffi } = await import('koffi')
    const winmm = koffi.load('winmm.dll')
    const begin = winmm.func('uint32_t __stdcall timeBeginPeriod(uint32_t)')
    const end = winmm.func('uint32_t __stdcall timeEndPeriod(uint32_t)')
    let precise = false
    setTimerPrecision = active => {
      if (active === precise) return
      precise = active ? begin(1) === 0 : end(1) !== 0
    }
    process.once('exit', () => setTimerPrecision(false))
  } catch (error) {
    console.warn('Windows 高精度计时不可用，使用系统默认定时器', error.message)
  }
}
const runtime = createRoomRuntime({ defaults: { ...DEFAULT_ROOM, rules }, configure: configuration.room, setTimerPrecision })
ws.on('connection', runtime.connect)
listen(createServer(serve), port, false)
if (tls) listen(createTlsServer({ key: readFileSync(tls.key), cert: readFileSync(tls.cert) }, serve), tls.port ?? 4443, true)
const heartbeat = setInterval(() => {
  for (const client of ws.clients) {
    if (client.heartbeat === false) { client.terminate(); continue }
    client.heartbeat = false
    client.once('pong', () => { client.heartbeat = true })
    client.ping()
  }
}, 5000).unref()

function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  clearInterval(heartbeat)
  runtime.close()
  for (const { server } of listeners) server.close()
  for (const client of ws.clients) client.close(SERVER_SHUTDOWN_CLOSE_CODE, 'Server shutdown')
  ws.close()
  setTimeout(() => {
    for (const client of ws.clients) client.terminate()
    for (const { server } of listeners) server.closeAllConnections()
  }, 2000).unref()
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)

