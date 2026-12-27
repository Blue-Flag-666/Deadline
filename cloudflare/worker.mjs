const base = '/deadline'
const roomPath = /^\/deadline\/api\/signal\/([a-zA-Z0-9]{6})$/

// Cloudflare routes the handshake and ICE candidates. Match traffic stays peer-to-peer.
export class RoomSignal {
  constructor(state) { this.state = state }
  fetch(request) {
    const params = new URL(request.url).searchParams
    const key = params.get('host')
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
      socket.send(JSON.stringify({ type: current && guestCount >= 7 ? 'full' : 'unavailable' }))
      socket.close(1000, 'Room unavailable')
    } else {
      current.send(JSON.stringify({ type: 'guest', id, trickle: params.get('ice') === '1' }))
    }
    return new Response(null, { status: 101, webSocket: client })
  }
  webSocketMessage(socket, message) {
    if (typeof message !== 'string' || message.length > 12_000) { socket.close(1009, 'Invalid signal'); return }
    const isHost = this.state.getTags(socket).includes('host')
    let data
    try { data = JSON.parse(message) } catch { return }
    const id = isHost ? data?.id : socket.deserializeAttachment()
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) return
    let signal
    if (isHost && data?.type === 'full') signal = { type: 'full' }
    else if (!isHost && data?.type === 'retry6') signal = { type: 'retry6', id }
    else if (data?.type === 'ice') {
      if (typeof data.candidate !== 'string' || !/^candidate:[^\r\n]{1,1024}$/.test(data.candidate)
          || !/ typ (host|srflx)( |$)/.test(data.candidate)) return
      signal = { type: 'ice', id, candidate: data.candidate }
    } else {
      if (data?.type !== (isHost ? 'offer' : 'answer') || typeof data.sdp !== 'string') return
      signal = { type: data.type, id, sdp: data.sdp, trickle: data.trickle === true }
    }
    if (data.ipv6Only === true) signal.ipv6Only = true
    const target = this.state.getWebSockets(isHost ? id : 'host').find(ws => ws.readyState === WebSocket.OPEN)
    target?.send(JSON.stringify(signal))
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/' || url.pathname === base) {
      url.pathname = base + '/'
      return Response.redirect(url, 308)
    }
    if (!url.pathname.startsWith(base + '/')) return new Response('Not found', { status: 404 })
    const signal = roomPath.exec(url.pathname)
    if (signal) {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('WebSocket required', { status: 426 })
      if (request.headers.get('Origin') !== url.origin) return new Response('Forbidden', { status: 403 })
      return env.ROOM_SIGNAL.getByName(signal[1].toUpperCase()).fetch(request)
    }
    if (url.pathname.startsWith(base + '/api/')) return new Response('Not found', { status: 404 })
    url.pathname = url.pathname.slice(base.length)
    if (url.pathname === '/') url.pathname = '/index.html'
    if (url.pathname.endsWith('.glb') && !request.headers.has('Range') && ['GET', 'HEAD'].includes(request.method)) {
      const encodings = request.cf?.clientAcceptEncoding ?? request.headers.get('Accept-Encoding') ?? ''
      if (encodings.split(',').some(token => token.trim().toLowerCase() === 'br')) {
        const variant = new URL(url)
        variant.pathname += '.br'
        const encoded = await env.ASSETS.fetch(new Request(variant, request))
        if (encoded.status === 200 || encoded.status === 304) {
          const headers = new Headers(encoded.headers)
          headers.set('Content-Type', 'model/gltf-binary')
          headers.set('Content-Encoding', 'br')
          headers.set('Vary', 'Accept-Encoding')
          return new Response(encoded.body, { status: encoded.status, headers, encodeBody: 'manual' })
        }
      }
    }
    const asset = await env.ASSETS.fetch(new Request(url, request))
    const live = ['/index.html', '/sw.js', '/version.json'].includes(url.pathname)
    if (live || (asset.ok && (url.pathname.startsWith('/assets/') || url.pathname.endsWith('.glb')))) {
      const headers = new Headers(asset.headers)
      if (live) headers.set('Cache-Control', 'no-store')
      else if (url.pathname.endsWith('.glb')) headers.set('Vary', 'Accept-Encoding')
      else headers.set('Cache-Control', 'public, max-age=31536000, immutable')
      return new Response(asset.body, { status: asset.status, headers })
    }
    return asset
  },
}
