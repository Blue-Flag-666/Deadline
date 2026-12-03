import { PHYSICS } from '../config/defaults.ts'
import type { Driver, Frame, Input } from '../shared/protocol.ts'
import { COMPACT_FRAME_PROTOCOL, SEAT_REPLACED_CLOSE_CODE, SERVER_SHUTDOWN_CLOSE_CODE, packInput,
  riderIdentity, unpackFrame, unpackRosterFrame } from '../shared/wire.ts'
import { browserRoomCode, hostBrowserRoom, joinBrowserRoom, type RoomSocket } from './browser-room.ts'
import { siteRoot } from './site.ts'
const SEAT = 'deadline/seat/v1'
const BROWSER_SEAT = 'deadline/browser-seat/v1'

export class Connection {
  socket?: WebSocket | RoomSocket
  browserCode?: string
  private retry?: number
  private reconnectDeadline?: number
  private token?: { code: string; token: string }
  private closing = false
  private compactInput = false
  private lostAt = 0
  private previous?: { kind: string; code?: string; name?: string; color?: number }
  latency?: number
  constructor(
    private onMessage: (data: Record<string, any>) => void,
    private onStatus: (status: string) => void,
    private onLatency: (latency: number) => void,
  ) {}
  restore(invite: string | null, browser = false) {
    let saved: { code?: string; token?: string; browserCode?: string } | null
    try { saved = JSON.parse(sessionStorage.getItem(browser ? BROWSER_SEAT : SEAT) ?? 'null') }
    catch { return }
    if (!saved?.code || !saved.token) return
    if (browser) {
      if (!saved.browserCode || !browserRoomCode.test(saved.browserCode) || (invite && invite.toLowerCase() !== saved.browserCode)) return
      this.browserCode = saved.browserCode
    } else if (invite && invite.toUpperCase() !== saved.code) return
    this.token = { code: saved.code, token: saved.token }
    this.closing = false
    this.startReconnectWindow()
    this.connect()
  }
  openBrowser(first: { kind: 'create' | 'join'; code?: string; name: string; color?: number }) {
    this.close()
    this.closing = false
    this.previous = first
    if (first.kind === 'create') {
      if (typeof RTCPeerConnection !== 'function') throw new Error('此浏览器无法开启浏览器房间')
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
  open(first: { kind: string; code?: string; name?: string; color?: number }, url = location.origin) {
    this.close()
    this.closing = false
    this.lostAt = 0
    this.previous = first
    const site = new URL(url, location.origin)
    if (!/^https?:$/.test(site.protocol)) throw new Error('请输入 HTTP 或 HTTPS 局域网地址')
    if (site.origin !== location.origin) {
      const dest = new URL('/', site.origin)
      if ('code' in first) dest.searchParams.set('room', String(first.code))
      location.assign(dest)
      return
    }
    this.connect()
  }
  private connect(host?: RoomSocket) {
    const matchUrl = new URL('match', siteRoot)
    matchUrl.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    this.compactInput = false
    this.onStatus(this.lostAt ? '正在重连…' : '正在连接…')
    const socket = this.socket = host ?? (this.browserCode ? joinBrowserRoom(this.browserCode)
      : new WebSocket(matchUrl, COMPACT_FRAME_PROTOCOL))
    let drivers: Driver[] = []
    socket.addEventListener('open', () => {
      const first = this.token ? { kind: 'resume', ...this.token } : this.previous!
      this.send({ ...first, rosterFrames: true })
    })
    socket.addEventListener('message', (event: Event) => {
      if (this.socket !== socket) return
      const data = JSON.parse(String((event as MessageEvent).data)) as Record<string, any>
      if (data.kind === 'joined') {
        this.compactInput = data.compactInput === true
        this.token = { code: data.lobby.code, token: data.token }
        try {
          if (!host) sessionStorage.setItem(this.browserCode ? BROWSER_SEAT : SEAT, JSON.stringify({ ...this.token, browserCode: this.browserCode }))
        } catch { /* private browsing */ }
        this.lostAt = 0
        clearTimeout(this.reconnectDeadline)
        this.onStatus('已连接')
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
        this.onStatus(host ? '无法开房，请检查网页连接后重试' : this.browserCode
          ? '无法直连房主。请核对房间码，并确认已连接同一网络' : '无法连接房主。请确认已启动局域网服务')
        return
      }
      if (!this.lostAt) this.startReconnectWindow()
      this.onStatus('连接中断，正在重连…')
      this.retry = window.setTimeout(() => this.connect(), 1250)
    })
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
    try { sessionStorage.removeItem(this.browserCode ? BROWSER_SEAT : SEAT) } catch { /* private browsing */ }
    this.browserCode = undefined
  }
}

