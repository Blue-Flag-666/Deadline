import { PHYSICS } from '../config/defaults.ts'
import type { Driver, Frame, Input } from '../shared/protocol.ts'
import { SEAT_REPLACED_CLOSE_CODE, SERVER_SHUTDOWN_CLOSE_CODE, packInput,
  riderIdentity, TrailAssembly, unpackFrame, unpackRosterFrame } from '../shared/wire.ts'
import { browserRoomCode, hostBrowserRoom, joinBrowserRoom, ROOM_FULL, ROOM_UNAVAILABLE, type RoomSocket } from './browser-room.ts'
const BROWSER_SEAT = 'deadline/browser-seat/v1'

export class Connection {
  socket?: RoomSocket
  browserCode?: string
  private retry?: number
  private reconnectDeadline?: number
  private token?: { code: string; token: string }
  private closing = false
  private compactInput = false
  private lostAt = 0
  private previous?: { kind: string; code?: string; name?: string; color?: number }
  get reconnecting() { return this.lostAt > 0 }
  get reconnectSeconds() { return Math.max(0, Math.ceil((PHYSICS.reconnectMs + this.lostAt - performance.now()) / 1000)) }
  get joining() { return !this.closing && this.socket !== undefined && this.socket.readyState !== WebSocket.CLOSED && !this.token }
  latency?: number
  constructor(
    private onMessage: (data: Record<string, any>) => void,
    private onStatus: (status: string) => void,
    private onLatency: (latency: number) => void,
  ) {}
  restore(invite: string | null) {
    let saved: { code?: string; token?: string; browserCode?: string } | null
    try { saved = JSON.parse(sessionStorage.getItem(BROWSER_SEAT) ?? 'null') }
    catch { return }
    if (!saved?.code || !saved.token || typeof RTCPeerConnection !== 'function') return
    if (!saved.browserCode || !browserRoomCode.test(saved.browserCode) || (invite && invite.toLowerCase() !== saved.browserCode)) return
    this.browserCode = saved.browserCode
    this.token = { code: saved.code, token: saved.token }
    this.closing = false
    this.startReconnectWindow()
    this.connect()
  }
  open(first: { kind: 'create' | 'join'; code?: string; name: string; color?: number }) {
    this.close()
    if (typeof RTCPeerConnection !== 'function') throw new Error('此浏览器暂不支持 WebRTC 联机')
    this.closing = false
    this.previous = first
    if (first.kind === 'create') {
      const host = hostBrowserRoom()
      this.browserCode = host.code
      this.connect(host.socket)
    } else {
      if (!first.code || !browserRoomCode.test(first.code)) throw new Error('请粘贴邀请链接，或输入 16 位浏览器房间码')
      this.browserCode = first.code.toLowerCase()
      this.previous = { ...first, code: first.code.slice(0, 6).toUpperCase() }
      this.connect()
    }
  }
  private connect(host?: RoomSocket) {
    if (!this.browserCode) return
    this.compactInput = false
    const socket = this.socket = host ?? joinBrowserRoom(this.browserCode, ipv6 => {
      if (!this.reconnecting) this.onStatus(ipv6 ? '正在使用 IPv6 重试…' : '正在尝试跨网直连…')
    })
    this.onStatus(this.lostAt ? '正在重连…' : '正在连接…')
    const assembly = new TrailAssembly()
    let drivers: Driver[] = []
    socket.addEventListener('open', () => {
      const first = this.token ? { kind: 'resume', ...this.token } : this.previous!
      this.send({ ...first, rosterFrames: true, trailBatches: true, packedTrails: !host })
    })
    socket.addEventListener('message', (event: Event) => {
      if (this.socket !== socket) return
      const data = JSON.parse(String((event as MessageEvent).data))
      if (data.kind === 'route') {
        if (!host && (data.family === 'IPv6' || data.family === 'IPv4')) socket.family = data.family
        return
      }
      if (data.kind === 'trail-batch') {
        if (!assembly.append(data)) socket.close()
        else if (data.offset === 0) this.onStatus('正在同步光墙…')
        return
      }
      if (data.kind === 'started' || data.kind === 'compact-frame' || data.kind === 'frame') {
        if (!assembly.finish(data.frame, data.trailCount)) { socket.close(); return }
        if (data.kind === 'started' && this.reconnecting) this.ready()
        else if (data.trailCount) this.onStatus('已连接')
      }
      if (data.kind === 'joined') {
        this.compactInput = data.compactInput === true
        this.token = { code: data.lobby.code, token: data.token }
        try {
          if (!host) sessionStorage.setItem(BROWSER_SEAT, JSON.stringify({ ...this.token, browserCode: this.browserCode }))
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
      if (this.closing || this.socket !== socket) return
      const code = (event as CloseEvent).code
      if (code === SERVER_SHUTDOWN_CLOSE_CODE || (host && this.token)) {
        this.expire('房主已关闭服务，房间已结束')
        return
      }
      if (code === SEAT_REPLACED_CLOSE_CODE) {
        this.expire('席位已在另一个页面恢复')
        return
      }
      this.latency = undefined
      if (!this.token) {
        this.onStatus(code === ROOM_FULL ? '房间已满，最多容纳 8 名车手'
          : code === ROOM_UNAVAILABLE ? '房间不存在或房主离线，请核对房间码'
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
    this.reconnectDeadline = window.setTimeout(() => this.expire('房主离线，重连时间已过'), PHYSICS.reconnectMs)
  }
  private expire(message: string) {
    this.close()
    this.onMessage({ kind: 'expired', message })
  }
  send(message: object) {
    if (this.socket?.readyState === WebSocket.OPEN && this.socket.bufferedAmount < 96_000) this.socket.send(JSON.stringify(message))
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
    try { sessionStorage.removeItem(BROWSER_SEAT) } catch { /* private browsing */ }
    this.browserCode = undefined
  }
}

