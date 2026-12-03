const base = '/deadline'
const roomPath = /^\/deadline\/api\/signal\/([0-9a-f]{16})$/

// Only the initial WebRTC offer and answer pass through Cloudflare.
export class RoomSignal {
  constructor(state) { this.state = state }
  fetch(request) {
    const key = new URL(request.url).searchParams.get('host')
    if (key !== null && !/^[0-9a-f]{32}$/.test(key)) return new Response('Invalid host', { status: 400 })
    const current = this.state.getWebSockets('host').find(ws => ws.readyState === WebSocket.OPEN)
    if (key !== null && current && current.deserializeAttachment() !== key) return new Response('Room in use', { status: 409 })
    const guestCount = this.state.getWebSockets('guest').length
    const [client, socket] = Object.values(new WebSocketPair())
    const role = key ? 'host' : 'guest'
    const id = key ?? crypto.randomUUID()
    this.state.acceptWebSocket(socket, [role, id])
    socket.serializeAttachment(id)
    if (key) {
      current?.close(1000, 'Reopened')
      socket.send(JSON.stringify({ type: 'ready' }))
    } else if (!current || current.readyState !== WebSocket.OPEN || guestCount >= 7) {
      socket.send(JSON.stringify({ type: 'unavailable' }))
      socket.close(1000, 'Room unavailable')
    } else {
      current.send(JSON.stringify({ type: 'guest', id }))
    }
    return new Response(null, { status: 101, webSocket: client })
  }
  webSocketMessage(socket, message) {
    if (typeof message !== 'string' || message.length > 12_000) { socket.close(1009, 'Invalid signal'); return }
    const isHost = this.state.getTags(socket).includes('host')
    let data
    try { data = JSON.parse(message) } catch { return }
    if (data?.type !== (isHost ? 'offer' : 'answer') || typeof data.sdp !== 'string') return
    const id = isHost ? data.id : socket.deserializeAttachment()
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) return
    const target = this.state.getWebSockets(isHost ? id : 'host').find(ws => ws.readyState === WebSocket.OPEN)
    target?.send(JSON.stringify({ type: data.type, id, sdp: data.sdp }))
  }
}

export default {
  fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/' || url.pathname === base) {
      url.pathname = base + '/'
      return Response.redirect(url, 308)
    }
    if (!url.pathname.startsWith(base + '/')) return new Response('Not found', { status: 404 })
    if (url.pathname === base + '/api/server') {
      return Response.json({ roomTransport: 'browser' }, { headers: { 'Cache-Control': 'no-store' } })
    }
    const signal = roomPath.exec(url.pathname)
    if (signal) {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('WebSocket required', { status: 426 })
      if (request.headers.get('Origin') !== url.origin) return new Response('Forbidden', { status: 403 })
      return env.ROOM_SIGNAL.getByName(signal[1]).fetch(request)
    }
    url.pathname = url.pathname.slice(base.length)
    if (url.pathname === '/') url.pathname = '/index.html'
    return env.ASSETS.fetch(new Request(url, request))
  },
}
