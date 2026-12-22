import { MAX_CLIENT_MESSAGE, SEAT_REPLACED_CLOSE_CODE, SERVER_SHUTDOWN_CLOSE_CODE } from '../shared/wire.ts'
import { ROOM_ICE } from '../config/defaults.ts'
import { randomRoomCode } from '../shared/roomCode.ts'
import { candidateStage, DirectPeer, observeFamily, type PeerSignal } from './directPeer.ts'
import { siteRoot } from './site.ts'

export const ROOM_FULL = 4003
export const ROOM_UNAVAILABLE = 4004

export class RoomSocket extends EventTarget {
  family?: 'IPv4' | 'IPv6'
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

type Signal = ({ type: 'ready' | 'guest' | 'retry6' | 'unavailable' | 'full'; trickle?: boolean } | PeerSignal) & { id?: string }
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

export function joinBrowserRoom(code: string, onPublicAttempt?: (ipv6: boolean) => void) {
  const signaling = signalSocket(code)
  let link: DirectPeer | undefined
  let channel: RTCDataChannel | undefined
  let retryTimer = 0
  let requestedIPv6 = false
  const socket = new RoomSocket(text => {
    if (channel?.readyState !== 'open' || channel.bufferedAmount > 96_000) return
    try { sendChannel(channel, text) } catch { socket.close() }
  }, () => { clearTimeout(timeout); clearTimeout(retryTimer); signaling.close(); link?.finish(); link?.rtc.close() })
  const timeout = window.setTimeout(() => socket.close(), ROOM_ICE.connectTimeoutMs)
  function retryIPv6() {
    if (requestedIPv6 || socket.readyState !== WebSocket.CONNECTING || signaling.readyState !== WebSocket.OPEN) return
    requestedIPv6 = true
    signaling.send(JSON.stringify({ type: 'retry6' }))
  }
  signaling.onclose = () => { if (socket.readyState === WebSocket.CONNECTING) socket.close() }
  signaling.onmessage = async ({ data }) => {
    if (socket.readyState !== WebSocket.CONNECTING) return
    const signal = JSON.parse(data) as Signal
    if (signal.type === 'full') { socket.close(ROOM_FULL); return }
    if (signal.type === 'unavailable') { socket.close(ROOM_UNAVAILABLE); return }
    if (signal.type === 'ice') {
      if (link && link.ipv6Only === !!signal.ipv6Only) link.add(signal.candidate)
      return
    }
    if (signal.type !== 'offer' || !signal.sdp) return
    if (link) {
      if (!requestedIPv6 || !signal.ipv6Only || link.ipv6Only) return
      link.finish()
      link.rtc.close()
      channel = undefined
    }
    try {
      let notified = !!signal.ipv6Only
      if (notified) onPublicAttempt?.(true)
      const attempt: DirectPeer = new DirectPeer(signal.trickle === true, message => {
        if (link !== attempt || signaling.readyState !== WebSocket.OPEN) return
        signaling.send(JSON.stringify(message))
        if (!notified && message.type === 'ice' && candidateStage(message.candidate) > 0) {
          notified = true
          onPublicAttempt?.(false)
        }
      }, signal.ipv6Only)
      link = attempt
      const failed = () => {
        if (link !== attempt) return
        if (signal.trickle && !attempt.ipv6Only && socket.readyState === WebSocket.CONNECTING) retryIPv6()
        else socket.close()
      }
      peerState(attempt.rtc, failed)
      attempt.rtc.ondatachannel = event => {
        if (link === attempt) receive(event.channel, failed)
      }
      await attempt.accept('offer', signal.sdp)
      await attempt.publish('answer')
      if (signal.trickle && !attempt.ipv6Only && !requestedIPv6) {
        retryTimer = window.setTimeout(retryIPv6, ROOM_ICE.retryIPv6AfterMs)
      }
    } catch { socket.close() }
  }
  function receive(next: RTCDataChannel, failed: () => void) {
    if (channel || next.label !== matchChannel) { next.close(); return }
    channel = next
    channel.onopen = () => {
      if (channel !== next || !link) return
      clearTimeout(timeout)
      clearTimeout(retryTimer)
      link.finish()
      observeFamily(link.rtc, family => { socket.family = family })
      socket.open()
      signaling.close()
    }
    channel.onclose = failed
    receiveChannel(channel, text => {
      if (text.startsWith('!')) socket.close(Number(text.slice(1)))
      else socket.message(text)
    }, () => socket.close(), 8_000_000)
  }
  return socket
}

export function hostBrowserRoom() {
  const code = randomRoomCode()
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
      const pending = peers.get(id)
      if (signal.type === 'ice') {
        if (pending && pending.link.ipv6Only === !!signal.ipv6Only) pending.link.add(signal.candidate)
        return
      }
      if (signal.type === 'answer' && signal.sdp) {
        if (!pending || pending.link.ipv6Only !== !!signal.ipv6Only) return
        try { await pending.link.accept('answer', signal.sdp) }
        catch { pending.close() }
        return
      }
      const ipv6Only = signal.type === 'retry6'
      if (ipv6Only) {
        // Reuse this guest's signaling ID and never replace an established game channel.
        if (pending?.link.ipv6Only || pending?.link.rtc.connectionState === 'connected') return
        pending?.close()
      } else if (signal.type !== 'guest' || pending) return
      if (peers.size >= 7) {
        if (signaling.readyState === WebSocket.OPEN) signaling.send(JSON.stringify({ type: 'full', id }))
        return
      }
      const endpoint = signaling
      const link: DirectPeer = new DirectPeer(ipv6Only || signal.trickle === true, message => {
        if (endpoint.readyState === WebSocket.OPEN && peers.get(id)?.link === link) endpoint.send(JSON.stringify({ ...message, id }))
      }, ipv6Only)
      const peer = link.rtc
      const channel = peer.createDataChannel(matchChannel)
      let port: MessagePort | undefined
      const close = (shutdown = false) => {
        if (peers.get(id)?.link !== link) return
        peers.delete(id)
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
        if (peers.get(id)?.link !== link) return
        clearTimeout(timeout)
        link.finish()
        // The guest may see only mDNS and an anonymized peer-reflexive candidate.
        observeFamily(peer, family => {
          if (channel.readyState === 'open') sendChannel(channel, JSON.stringify({ kind: 'route', family }))
        })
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
      receiveChannel(channel, text => { if (!text.startsWith('!')) port?.postMessage(text) }, close, MAX_CLIENT_MESSAGE)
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
