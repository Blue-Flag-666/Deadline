import { SEAT_REPLACED_CLOSE_CODE, SERVER_SHUTDOWN_CLOSE_CODE } from '../shared/wire.ts'
import { ROOM_ICE } from '../config/defaults.ts'
import { candidateStage, DirectPeer, type PeerSignal } from './directPeer.ts'
import { siteRoot } from './site.ts'

export const browserRoomCode = /^[a-f0-9]{16}$/i
export const ROOM_FULL = 4003
export const ROOM_UNAVAILABLE = 4004

export class RoomSocket extends EventTarget {
  readyState = WebSocket.CONNECTING as number
  bufferedAmount = 0
  constructor(private write: (text: string) => void, private dispose: () => void) { super() }
  open() {
    if (this.readyState !== WebSocket.CONNECTING) return
    this.readyState = WebSocket.OPEN
    this.dispatchEvent(new Event('open'))
  }
  message(text: string) { this.dispatchEvent(new MessageEvent('message', { data: text })) }
  send(text: string) { if (this.readyState === WebSocket.OPEN) this.write(text) }
  close(code = 1000) {
    if (this.readyState === WebSocket.CLOSED) return
    this.readyState = WebSocket.CLOSED
    this.dispose()
    this.dispatchEvent(new CloseEvent('close', { code }))
  }
}

type Signal = ({ type: 'ready' | 'guest' | 'unavailable' | 'full'; trickle?: boolean } | PeerSignal) & { id?: string }
const matchChannel = 'deadline'
const randomCode = (bytes: number) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), b => b.toString(16).padStart(2, '0')).join('')
function signalSocket(code: string, hostKey?: string) {
  const url = new URL('api/signal/' + code, siteRoot)
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  if (hostKey) url.searchParams.set('host', hostKey)
  else url.searchParams.set('ice', '1')
  return new WebSocket(url)
}

function peerState(peer: RTCPeerConnection, close: () => void) {
  let disconnect = 0
  peer.onconnectionstatechange = () => {
    clearTimeout(disconnect)
    if (peer.connectionState === 'failed') close()
    if (peer.connectionState === 'disconnected') disconnect = window.setTimeout(close, 2500)
  }
}

function sendChannel(channel: RTCDataChannel, text: string) {
  const blockSize = 8000
  for (let offset = 0; offset < text.length;) {
    let end = Math.min(offset + blockSize, text.length)
    const last = text.charCodeAt(end - 1)
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--
    channel.send((end < text.length ? '+' : '=') + text.slice(offset, end))
    offset = end
  }
}

function receiveChannel(channel: RTCDataChannel, receive: (text: string) => void, close: () => void, limit: number) {
  let partial = ''
  channel.onmessage = ({ data }) => {
    if (data === '!' + SERVER_SHUTDOWN_CLOSE_CODE || data === '!' + SEAT_REPLACED_CLOSE_CODE) { receive(data); return }
    if (typeof data !== 'string' || !['=', '+'].includes(data[0]) || data.length + partial.length > limit) { close(); return }
    partial += data.slice(1)
    if (data[0] === '=') { const text = partial; partial = ''; receive(text) }
  }
}

export function joinBrowserRoom(code: string, onPublicAttempt?: () => void) {
  const signaling = signalSocket(code)
  let link: DirectPeer | undefined
  let channel: RTCDataChannel | undefined
  const socket = new RoomSocket(text => {
    if (channel?.readyState !== 'open' || channel.bufferedAmount > 96_000) return
    try { sendChannel(channel, text) } catch { socket.close() }
  }, () => { clearTimeout(timeout); signaling.close(); link?.finish(); link?.rtc.close() })
  const timeout = window.setTimeout(() => socket.close(), ROOM_ICE.connectTimeoutMs)
  signaling.onclose = () => { if (socket.readyState === WebSocket.CONNECTING) socket.close() }
  signaling.onmessage = async ({ data }) => {
    if (socket.readyState !== WebSocket.CONNECTING) return
    const signal = JSON.parse(data) as Signal
    if (signal.type === 'full') { socket.close(ROOM_FULL); return }
    if (signal.type === 'unavailable') { socket.close(ROOM_UNAVAILABLE); return }
    if (signal.type === 'ice') { link?.add(signal.candidate); return }
    if (signal.type !== 'offer' || !signal.sdp || link) return
    try {
      link = new DirectPeer(signal.trickle === true, message => {
        if (signaling.readyState !== WebSocket.OPEN) return
        signaling.send(JSON.stringify(message))
        if (onPublicAttempt && message.type === 'ice' && candidateStage(message.candidate) > 0) {
          onPublicAttempt()
          onPublicAttempt = undefined
        }
      })
      peerState(link.rtc, () => socket.close())
      link.rtc.ondatachannel = receive
      await link.accept('offer', signal.sdp)
      await link.publish('answer')
    } catch { socket.close() }
  }
  function receive({ channel: next }: RTCDataChannelEvent) {
    if (channel || next.label !== matchChannel) { next.close(); return }
    channel = next
    channel.onopen = () => { clearTimeout(timeout); link?.finish(); socket.open(); signaling.close() }
    channel.onclose = () => socket.close()
    receiveChannel(channel, text => {
      if (text.startsWith('!')) socket.close(Number(text.slice(1)))
      else socket.message(text)
    }, () => socket.close(), 8_000_000)
  }
  return socket
}

export function hostBrowserRoom() {
  const code = randomCode(8)
  const hostKey = randomCode(16)
  const worker = new Worker(new URL('./room.worker.ts', import.meta.url), { type: 'module' })
  const peers = new Map<string, { link: DirectPeer; close: (shutdown?: boolean) => void }>()
  const own = new MessageChannel()
  let signaling: WebSocket
  let retry = 0
  let delay = 0
  const socket = new RoomSocket(text => own.port1.postMessage(text), () => {
    clearTimeout(retry)
    clearTimeout(delay)
    for (const guest of peers.values()) guest.close(true)
    signaling?.close()
    own.port1.close()
    worker.terminate()
  })
  const connectSignaling = () => {
    signaling = signalSocket(code, hostKey)
    signaling.onclose = () => {
      if (socket.readyState === WebSocket.OPEN) retry = window.setTimeout(connectSignaling, 1500)
      else if (socket.readyState === WebSocket.CONNECTING) socket.close()
    }
    signaling.onmessage = async ({ data }) => {
      const signal = JSON.parse(data) as Signal
      if (signal.type === 'ready') { clearTimeout(delay); socket.open(); return }
      if (!signal.id) return
      const { id } = signal
      if (signal.type === 'ice') { peers.get(id)?.link.add(signal.candidate); return }
      if (signal.type === 'answer' && signal.sdp) {
        const pending = peers.get(id)
        try { await pending?.link.accept('answer', signal.sdp) }
        catch { pending?.close() }
        return
      }
      if (signal.type !== 'guest' || peers.has(id)) return
      if (peers.size >= 7) {
        if (signaling.readyState === WebSocket.OPEN) signaling.send(JSON.stringify({ type: 'full', id }))
        return
      }
      const endpoint = signaling
      const link = new DirectPeer(signal.trickle === true, message => {
        if (endpoint.readyState === WebSocket.OPEN && peers.has(id)) endpoint.send(JSON.stringify({ ...message, id }))
      })
      const peer = link.rtc
      const channel = peer.createDataChannel(matchChannel)
      let port: MessagePort | undefined
      const close = (shutdown = false) => {
        if (!peers.delete(id)) return
        clearTimeout(timeout)
        link.finish()
        if (shutdown && channel.readyState === 'open') {
          try { channel.send('!' + SERVER_SHUTDOWN_CLOSE_CODE) } catch { /* peer already gone */ }
          window.setTimeout(() => peer.close(), 250)
        } else peer.close()
        port?.postMessage({ close: true })
        port?.close()
      }
      const timeout = window.setTimeout(close, ROOM_ICE.connectTimeoutMs)
      peers.set(id, { link, close })
      peerState(peer, close)
      channel.onclose = () => close()
      channel.onopen = () => {
        clearTimeout(timeout)
        link.finish()
        const bridge = new MessageChannel()
        port = bridge.port1
        port.onmessage = ({ data: outgoing }) => {
          if (outgoing.close) {
            if (outgoing.close === SEAT_REPLACED_CLOSE_CODE && channel.readyState === 'open') {
              try { channel.send('!' + outgoing.close) } catch { /* peer already gone */ }
              window.setTimeout(close, 250)
            } else close()
            return
          }
          try { sendChannel(channel, outgoing.text) }
          catch { close(); return }
          port?.postMessage({ buffered: channel.bufferedAmount, received: outgoing.text.length })
        }
        channel.bufferedAmountLowThreshold = 16_000
        channel.onbufferedamountlow = () => port?.postMessage({ buffered: channel.bufferedAmount, received: 0 })
        worker.postMessage('connect', [bridge.port2])
      }
      receiveChannel(channel, text => { if (!text.startsWith('!')) port?.postMessage(text) }, close, 16_384)
      try { await link.publish('offer') } catch { close() }
    }
  }
  own.port1.onmessage = ({ data }) => {
    if (data.close) { socket.close(data.close); return }
    socket.message(data.text)
    own.port1.postMessage({ buffered: 0, received: data.text.length })
  }
  worker.onerror = () => socket.close(SERVER_SHUTDOWN_CLOSE_CODE)
  worker.postMessage({ code }, [own.port2])
  delay = window.setTimeout(() => socket.close(), 8000)
  connectSignaling()
  return { code, socket }
}
