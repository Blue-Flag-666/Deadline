import { readFileSync } from 'node:fs'
import { createServer as http } from 'node:http'
import { createServer as https } from 'node:https'
import { WebSocketServer, WebSocket } from 'ws'
import { createRoomRuntime } from '../src/shared/rooms.mjs'
import { COMPACT_FRAME_PROTOCOL, MAX_CLIENT_MESSAGE, SERVER_SHUTDOWN_CLOSE_CODE } from '../src/shared/wire.ts'

function integer(value, fallback, max) {
  const n = Number(value ?? fallback)
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw new Error(`Expected a number from 1 to ${max}, received ${value}`)
  return n
}

// Serialize a reconnect snapshot one batch at a time. Other seats keep receiving
// frames while this socket drains, and no delta can overtake the snapshot.
function connect(rooms, ws) {
  let sending = false
  const queue = []
  function pump(error) {
    if (error) return ws.terminate()
    if (ws.readyState !== WebSocket.OPEN) return
    while (queue.length) {
      const item = queue[0].next()
      if (item.done) { queue.shift(); continue }
      sending = true
      ws.send(item.value, pump)
      return
    }
    sending = false
  }
  function enqueue(stream) {
    if (queue.length >= 64) return ws.terminate()
    queue.push(stream)
    if (!sending) pump()
  }
  let lastPong = Date.now()
  let windowStart = lastPong
  let messages = 0
  let largeMessages = 0
  const client = {
    local: false, protocol: ws.protocol,
    get readyState() { return ws.readyState },
    get bufferedAmount() { return sending ? Infinity : ws.bufferedAmount },
    on(event, handler) {
      if (event !== 'message') return ws.on(event, handler)
      ws.on('message', (data, binary) => {
        if (ws.readyState !== WebSocket.OPEN) return
        const now = Date.now()
        if (now - windowStart >= 1000) { windowStart = now; messages = largeMessages = 0 }
        if (binary || ++messages > 600 || (data.length > 256 && ++largeMessages > 30)) return ws.terminate()
        handler(data)
        if (!client.seat) ws.close(1000)
      })
    },
    close: (code, reason) => ws.close(code, reason),
    send: text => sending ? enqueue([text].values()) : ws.send(text),
    sendBatches: enqueue,
  }
  rooms.connect(client)
  const idle = setTimeout(() => { if (!client.seat) ws.close(1008, 'Join timeout') }, 12_000)
  const heartbeat = setInterval(() => {
    if (Date.now() - lastPong > 25_000 || ws.bufferedAmount > 2_000_000) return ws.terminate()
    if (ws.readyState === WebSocket.OPEN) ws.ping()
  }, 10_000)
  ws.on('pong', () => { lastPong = Date.now() })
  ws.once('close', () => { clearTimeout(idle); clearInterval(heartbeat); queue.length = 0 })
}

export function createDeadlineServer({ maxRooms = 16, origins = [], tls, roomCode } = {}) {
  const rooms = createRoomRuntime({ dedicated: true, maxRooms, roomCode })
  const server = tls ? https(tls) : http()
  const sockets = new WebSocketServer({
    noServer: true, perMessageDeflate: false, maxPayload: MAX_CLIENT_MESSAGE,
    handleProtocols: () => COMPACT_FRAME_PROTOCOL,
  })
  server.on('request', (req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify({ ok: true, protocol: COMPACT_FRAME_PROTOCOL }))
    } else {
      res.writeHead(404)
      res.end('Deadline WebSocket server. Connect to /ws')
    }
  })
  server.on('upgrade', (req, socket, head) => {
    const reject = reason => socket.end(`HTTP/1.1 ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    if (req.url !== '/ws' && req.url !== '/') return reject('404 Not Found')
    if (origins.length && !origins.includes(req.headers.origin)) return reject('403 Forbidden')
    if (!req.headers['sec-websocket-protocol']?.split(/,\s*/).includes(COMPACT_FRAME_PROTOCOL)) return reject('400 Bad Request')
    if (sockets.clients.size >= maxRooms * 8 + 8) return reject('503 Service Unavailable')
    sockets.handleUpgrade(req, socket, head, ws => connect(rooms, ws))
  })
  function close() {
    rooms.close()
    server.close()
    for (const ws of sockets.clients) ws.close(SERVER_SHUTDOWN_CLOSE_CODE, 'Server shutdown')
    const force = setTimeout(() => { for (const ws of sockets.clients) ws.terminate() }, 1500)
    force.unref()
    return new Promise(resolve => sockets.close(resolve))
  }
  return { server, close }
}

if (import.meta.main) {
  const { HOST, PORT, MAX_ROOMS, ROOM_CODE, ALLOWED_ORIGINS, TLS_CERT, TLS_KEY } = process.env
  if (!!TLS_CERT !== !!TLS_KEY) throw new Error('Set both TLS_CERT and TLS_KEY')
  const tls = TLS_CERT && { cert: readFileSync(TLS_CERT), key: readFileSync(TLS_KEY) }
  const origins = ALLOWED_ORIGINS?.split(',').map(s => new URL(s.trim()).origin)
  const { server, close } = createDeadlineServer({ maxRooms: integer(MAX_ROOMS, 16, 1000), roomCode: ROOM_CODE, origins, tls })
  // With no HOST, Node listens on :: (dual stack) and falls back to 0.0.0.0.
  server.listen({ host: HOST || undefined, port: integer(PORT, 8787, 65535), ipv6Only: false }, () => {
    const { address, family, port } = server.address()
    console.log(`Deadline listening on ${tls ? 'wss' : 'ws'}://${family === 'IPv6' ? '[' + address + ']' : address}:${port}/ws`)
  })
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
}
