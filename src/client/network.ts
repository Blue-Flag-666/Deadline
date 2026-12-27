import { PHYSICS } from '../config/defaults.ts'
import type { Driver, Frame, Input } from '../shared/protocol.ts'
import { shareableMusic, victoryClip, type Victory } from '../shared/soundtrack.ts'
import { COMPACT_FRAME_PROTOCOL, SEAT_REPLACED_CLOSE_CODE, SERVER_SHUTDOWN_CLOSE_CODE, packInput,
  riderIdentity, TrailAssembly, unpackFrame, unpackRosterFrame } from '../shared/wire.ts'
import { hostBrowserRoom, joinBrowserRoom, ROOM_FULL, ROOM_UNAVAILABLE, type RoomSocket } from './browser-room.ts'
import { roomCodePattern } from '../shared/roomCode.ts'
import { serverAddress, SERVER_ADDRESS_KEY } from './serverAddress.ts'
const ROOM_SEAT = 'deadline/room-seat/v2'

export class Connection {
  socket?: RoomSocket | (WebSocket & { family?: string })
  roomCode?: string
  server?: string
  private retry?: number
  private reconnectDeadline?: number
  private token?: { code: string; token: string }
  private closing = false
  private compactInput = false
  private lostAt = 0
  private previous?: { kind: string; code?: string; name?: string; color?: number; victory?: Victory[] }
  get reconnecting() { return this.lostAt > 0 }
  get reconnectSeconds() { return Math.max(0, Math.ceil((PHYSICS.reconnectMs + this.lostAt - performance.now()) / 1000)) }
  get joining() { return !this.closing && this.socket !== undefined && this.socket.readyState !== WebSocket.CLOSED && !this.token }
  latency?: number
  constructor(
    private onMessage: (data: Record<string, any>) => void,
    private onStatus: (status: string) => void,
    private onLatency: (latency: number) => void,
  ) {}
  restore(invite: { code: string; server?: string }) {
    let saved: { code?: string; token?: string; server?: string } | null
    try { saved = JSON.parse(sessionStorage.getItem(ROOM_SEAT) ?? 'null') }
    catch { return }
    if (!saved?.code || !saved.token || !roomCodePattern.test(saved.code)) return
    if ((invite.code || invite.server !== undefined) &&
        (invite.code.toUpperCase() !== saved.code || invite.server !== saved.server)) return
    if (!saved.server && typeof RTCPeerConnection !== 'function') return
    // A resume token is bound to the stored endpoint, never an invitation URL.
    if (saved.server) {
      try { this.server = serverAddress(saved.server, location.protocol === 'https:') }
      catch { return }
    }
    this.roomCode = saved.code
    this.token = { code: saved.code, token: saved.token }
    this.closing = false
    this.startReconnectWindow()
    this.connect()
  }
  open(first: { kind: 'create' | 'join'; code?: string; name: string; color?: number; victory?: Victory[] }, server?: string) {
    this.close()
    if ((first.kind === 'join' || first.code) && !roomCodePattern.test(first.code ?? '')) throw new Error('房间号需要 6 位英文字母或数字')
    if (server === undefined && typeof RTCPeerConnection !== 'function') throw new Error('此浏览器不支持 P2P，请选择独立服务器')
    this.closing = false
    this.previous = first
    if (server !== undefined) {
      this.server = serverAddress(server, location.protocol === 'https:')
      this.roomCode = first.code
      this.connect()
    } else if (first.kind === 'create') {
      const host = hostBrowserRoom()
      this.roomCode = host.code
      this.connect(host.socket)
    } else if (first.code) {
      this.roomCode = first.code
      this.connect()
    }
  }
  private connect(host?: RoomSocket) {
    if (!this.roomCode && !this.server) return
    this.compactInput = false
    const socket = this.socket = this.server ? new WebSocket(this.server, COMPACT_FRAME_PROTOCOL) : host ?? joinBrowserRoom(this.roomCode!, ipv6 => {
      if (!this.reconnecting) this.onStatus(ipv6 ? '正在使用 IPv6 重试…' : '正在尝试跨网直连…')
    })
    this.onStatus(this.lostAt ? '正在重连…' : '正在连接…')
    const timeout = this.server ? window.setTimeout(() => socket.close(), 12_000) : undefined
    const assembly = new TrailAssembly()
    let drivers: Driver[] = []
    let victory: Victory | undefined
    let victoryRound = 0
    socket.addEventListener('open', () => {
      if (this.socket !== socket) return
      const first = this.token ? { kind: 'resume', ...this.token } : this.previous!
      this.send({ ...first, rosterFrames: true, trailBatches: true, packedTrails: !host })
    })
    socket.addEventListener('message', (event: Event) => {
      if (this.socket !== socket) return
      let data
      try { data = JSON.parse(String((event as MessageEvent).data)) } catch { socket.close(); return }
      if (!data || typeof data.kind !== 'string') { socket.close(); return }
      if (data.kind === 'route') {
        if (!this.server && !host && (data.family === 'IPv6' || data.family === 'IPv4')) this.socket.family = data.family
        return
      }
      if (data.kind === 'trail-batch') {
        if (!assembly.append(data)) socket.close()
        else if (data.offset === 0) this.onStatus('正在同步光墙…')
        return
      }
      if (data.kind === 'started' || data.kind === 'compact-frame' || data.kind === 'frame') {
        if (!assembly.finish(data.frame, data.trailCount)) { socket.close(); return }
        // A fresh socket gets the clip in its full snapshot, including on reconnect.
        const frame = data.frame as Frame
        if (frame.phase === 'break') {
          if (victoryRound !== frame.round) {
            const clip = victoryClip(frame.victory)
            victory = clip && shareableMusic(clip.url, location.origin) ? clip : undefined
            victoryRound = frame.round
          }
          frame.victory = victory
        } else {
          victoryRound = 0
          victory = undefined
        }
        if (data.kind === 'started' && this.reconnecting) this.ready()
        else if (data.trailCount) this.onStatus('已连接')
      }
      if (data.kind === 'joined') {
        clearTimeout(timeout)
        if (typeof data.lobby?.code !== 'string' || !roomCodePattern.test(data.lobby.code)
            || (this.roomCode && data.lobby.code !== this.roomCode)) { socket.close(); return }
        this.roomCode = data.lobby.code
        if (this.server) {
          try { localStorage.setItem(SERVER_ADDRESS_KEY, this.server) } catch { /* private browsing */ }
        }
        this.compactInput = data.compactInput === true
        this.token = { code: data.lobby.code, token: data.token }
        try {
          if (!host) sessionStorage.setItem(ROOM_SEAT, JSON.stringify({ ...this.token, server: this.server }))
        } catch { /* private browsing */ }
        if (!data.lobby.active) this.ready()
      }
      if (data.kind === 'pong') {
        const latency = performance.now() - data.at
        if (typeof data.at === 'number' && Number.isFinite(latency) && latency >= 0) {
          this.latency = latency
          this.onLatency(latency)
        }
        return
      }
      if (data.kind === 'expired') {
        this.expire('房间已经关闭，或席位已过期')
        return
      }
      if (data.kind === 'error' && !this.token) this.close()
      if (data.kind === 'compact-frame') {
        const frame = data.roster ? unpackRosterFrame(data.frame, drivers) : unpackFrame(data.frame)
        this.onMessage({ kind: 'frame', frame })
        return
      }
      if (data.kind === 'started') drivers = (data.frame as Frame).riders.map(riderIdentity)
      this.onMessage(data)
    })
    socket.addEventListener('close', (event: Event) => {
      clearTimeout(timeout)
      if (this.closing || this.socket !== socket) return
      const code = (event as CloseEvent).code
      if (code === SERVER_SHUTDOWN_CLOSE_CODE || (host && this.token)) {
        this.expire(this.server ? '独立服务器已关闭，房间已结束' : '房主已关闭服务，房间已结束')
        return
      }
      if (code === SEAT_REPLACED_CLOSE_CODE) {
        this.expire('席位已在另一个页面恢复')
        return
      }
      this.latency = undefined
      if (!this.token) {
        this.onStatus(this.server ? '无法连接独立服务器，请检查地址、端口和证书'
          : code === ROOM_FULL ? '房间已满，最多容纳 8 名车手'
          : code === ROOM_UNAVAILABLE ? '房间不存在或房主离线，请核对房间号'
          : host ? '无法开房，请检查网页连接后重试' : '无法直连房主。请尝试切换网络，或连接同一 Wi-Fi 后重试')
        return
      }
      if (!this.lostAt) this.startReconnectWindow()
      this.onStatus('连接中断，正在重连…')
      this.retry = window.setTimeout(() => this.connect(), 1250)
    })
  }
  private ready() {
    this.lostAt = 0
    clearTimeout(this.reconnectDeadline)
    this.onStatus('已连接')
  }
  private startReconnectWindow() {
    this.lostAt = performance.now()
    clearTimeout(this.reconnectDeadline)
    this.reconnectDeadline = window.setTimeout(() => this.expire('连接中断，重连时间已过'), PHYSICS.reconnectMs)
  }
  private expire(message: string) {
    this.close()
    this.onMessage({ kind: 'expired', message })
  }
  send(message: object) {
    if (this.socket?.readyState !== WebSocket.OPEN || this.socket.bufferedAmount >= 96_000) return false
    this.socket.send(JSON.stringify(message))
    return true
  }
  drive(input: Input) {
    this.send(this.compactInput ? { kind: 'compact-input', input: packInput(input) } : { kind: 'input', input })
  }
  ping() { this.send({ kind: 'ping', at: performance.now() }) }
  close() {
    this.closing = true
    clearTimeout(this.retry)
    clearTimeout(this.reconnectDeadline)
    this.lostAt = 0
    if (this.socket?.readyState === WebSocket.OPEN) this.send({ kind: 'leave' })
    this.socket?.close()
    this.socket = undefined
    this.token = undefined
    this.latency = undefined
    try { sessionStorage.removeItem(ROOM_SEAT) } catch { /* private browsing */ }
    this.roomCode = undefined
    this.server = undefined
  }
}

