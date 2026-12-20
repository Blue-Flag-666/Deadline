import { ROOM_ICE } from '../config/defaults.ts'

type Description = 'offer' | 'answer'
export type PeerSignal = ({ type: Description; sdp: string; trickle: boolean } | { type: 'ice'; candidate: string }) & { ipv6Only?: boolean }

// mDNS can stand in for a host address even on a dual-stack network.
const localAddress = /^(?:[\w-]+\.local\.?$|10\.|127\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:|::1$)/i

function addressFamily(address?: string | null) {
  if (!address || address === '::' || address === '0.0.0.0') return
  if (address.includes(':') && !/^::ffff:/i.test(address)) return 'IPv6'
  if (/^(?:::ffff:)?\d+\.\d+\.\d+\.\d+$/i.test(address)) return 'IPv4'
}

export function candidateStage(line: string, ipv6Only = false) {
  if (!line.startsWith('candidate:') || /[\r\n]/.test(line)) return -1
  const fields = line.split(/ +/)
  if (fields[6] !== 'typ' || (fields[7] !== 'host' && fields[7] !== 'srflx')) return -1
  const ipv6 = addressFamily(fields[4]) === 'IPv6'
  if (ipv6Only && !ipv6) return -1
  if (fields[7] === 'host' && localAddress.test(fields[4])) return 0
  // A browser masking host addresses with mDNS may expose global IPv6 only via STUN.
  if (ipv6) return 1
  return fields[7] === 'host' ? 2 : 3
}

// Report only the address family of the selected pair, never the addresses.
async function selectedFamily(rtc: RTCPeerConnection) {
  const active = rtc.sctp?.transport?.iceTransport?.getSelectedCandidatePair?.()
  const family = addressFamily(active?.remote.address) ?? addressFamily(active?.local.address)
  if (family) return family
  const stats = await rtc.getStats()
  for (const item of stats.values()) {
    if (item.type !== 'transport' || !item.selectedCandidatePairId) continue
    const pair = stats.get(item.selectedCandidatePairId)
    if (!pair) continue
    return addressFamily(stats.get(pair.remoteCandidateId)?.address)
      ?? addressFamily(stats.get(pair.localCandidateId)?.address)
  }
}

export function observeFamily(rtc: RTCPeerConnection, report: (family: 'IPv4' | 'IPv6') => void) {
  const update = () => {
    void selectedFamily(rtc).then(family => {
      if (family && rtc.signalingState !== 'closed') report(family)
    }).catch(() => { /* Connection statistics are optional. */ })
  }
  update()
  rtc.sctp?.transport?.iceTransport?.addEventListener('selectedcandidatepairchange', update)
}

// Older tabs exchange one LAN-only SDP. New tabs signal candidates separately
// so a slow or unreachable STUN server never stalls the initial handshake.
function description(sdp: string, trickle: boolean) {
  return sdp.split(/\r?\n/).filter(line => {
    if (line.startsWith('a=candidate:')) return !trickle && candidateStage(line.slice(2)) === 0
    return !trickle || line !== 'a=end-of-candidates'
  }).join('\r\n')
}

export class DirectPeer {
  readonly rtc: RTCPeerConnection
  readonly ipv6Only: boolean
  private readonly trickle: boolean
  private readonly send: (signal: PeerSignal) => void
  private readonly outgoing: string[] = []
  private readonly incoming: string[] = []
  private timers: number[] = []
  private stage = -1
  private remoteReady = false
  private done = false

  constructor(trickle: boolean, send: (signal: PeerSignal) => void, ipv6Only = false) {
    this.trickle = trickle
    this.ipv6Only = ipv6Only
    this.send = ipv6Only ? signal => send({ ...signal, ipv6Only: true }) : send
    const urls = ipv6Only ? [ROOM_ICE.stunIPv6, ROOM_ICE.stun] : ROOM_ICE.stun
    this.rtc = new RTCPeerConnection({ iceServers: trickle ? [{ urls }] : [] })
    if (trickle) this.rtc.onicecandidate = ({ candidate }) => {
      const line = candidate?.candidate
      if (!line || this.done || candidateStage(line, this.ipv6Only) < 0) return
      this.outgoing.push(line)
      this.flush()
    }
  }

  async publish(type: Description) {
    const rtc = this.rtc
    const local = type === 'offer' ? await rtc.createOffer() : await rtc.createAnswer()
    await rtc.setLocalDescription(local)
    if (!this.trickle && rtc.iceGatheringState !== 'complete') {
      await new Promise<void>(resolve => {
        const finish = () => { clearTimeout(timer); rtc.onicegatheringstatechange = null; resolve() }
        const timer = window.setTimeout(finish, 3500)
        rtc.onicegatheringstatechange = () => { if (rtc.iceGatheringState === 'complete') finish() }
      })
    }
    if (this.done) return
    const sdp = this.trickle ? local.sdp : rtc.localDescription?.sdp
    if (!sdp) throw new Error('无法交换直连信息')
    this.send({ type, sdp: description(sdp, this.trickle), trickle: this.trickle })
    // The first attempt already gave LAN candidates a head start.
    this.stage = this.ipv6Only ? 1 : 0
    this.flush()
    if (this.remoteReady) this.schedule()
  }

  async accept(type: Description, sdp: string) {
    if (this.done || this.remoteReady) return
    await this.rtc.setRemoteDescription({ type, sdp: description(sdp, this.trickle) })
    if (this.done) return
    this.remoteReady = true
    for (const line of this.incoming.splice(0)) this.add(line)
    if (this.stage >= 0) this.schedule()
  }

  add(candidate: string) {
    if (!this.trickle || this.done || candidateStage(candidate, this.ipv6Only) < 0) return
    // The signaling socket can deliver ICE while setRemoteDescription is pending.
    if (!this.remoteReady) {
      if (this.incoming.length < 64) this.incoming.push(candidate)
      return
    }
    // Deadline negotiates a single data-channel media section. An unusable
    // address on one interface must not discard the other paths.
    void this.rtc.addIceCandidate({ candidate, sdpMLineIndex: 0 }).catch(() => {})
  }

  private schedule() {
    if (!this.trickle || this.ipv6Only || this.done || this.timers.length) return
    // Give the LAN pair a head start after both descriptions are in place.
    this.timers = [ROOM_ICE.ipv6AfterMs, ROOM_ICE.ipv4AfterMs, ROOM_ICE.mappedIPv4AfterMs].map((ms, i) =>
      window.setTimeout(() => { this.stage = i + 1; this.flush() }, ms))
  }

  private flush() {
    if (this.done || this.stage < 0) return
    for (let i = 0; i < this.outgoing.length;) {
      const candidate = this.outgoing[i]
      if (candidateStage(candidate) > this.stage) { i++; continue }
      this.outgoing.splice(i, 1)
      this.send({ type: 'ice', candidate })
    }
  }

  finish() {
    this.done = true
    this.rtc.onicecandidate = null
    for (const timer of this.timers) clearTimeout(timer)
    this.incoming.length = this.outgoing.length = 0
  }
}
