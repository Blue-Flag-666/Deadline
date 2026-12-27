import { ARENAS } from './maps.ts'
import { Match } from './simulation.ts'
import { victoryClips } from './soundtrack.ts'
import { randomRoomCode, roomCodePattern } from './roomCode.ts'
import { COMPACT_FRAME_PROTOCOL, packFrame, packRosterFrame, SEAT_REPLACED_CLOSE_CODE, splitFrame, TRAILS_PER_BATCH, unpackInput } from './wire.ts'
import { COLORS, DEFAULT_ROOM, PHYSICS, TICK_HZ, SNAPSHOT_HZ, PEER_SNAPSHOT_HZ, readRules } from '../config/defaults.ts'

const colorSlots = COLORS.map((_, index) => index)
const validColor = color => Number.isInteger(color) && colorSlots.includes(color)
const driverName = value => typeof value === 'string' ? value.trim().slice(0, 20).trimEnd() : ''
const randomHex = length => Array.from(crypto.getRandomValues(new Uint8Array(length)), byte => byte.toString(16).padStart(2, '0')).join('')

function settings(room, data) {
  const arena = data.arena ?? room.arena
  if (!ARENAS.some(map => map.id === arena)) throw new Error('未知竞技场')
  const next = readRules(data.rules ?? {}, room.rules)
  const bots = data.bots ?? room.bots
  const difficulty = data.difficulty ?? room.difficulty
  if (!Number.isInteger(bots) || bots < 0 || bots > 7 || ![1, 2, 3].includes(difficulty)) throw new Error('AI 设置无效')
  if (data.grouped !== undefined && typeof data.grouped !== 'boolean') throw new Error('组队设置无效')
  Object.assign(room, { arena, rules: next, bots, difficulty, grouped: data.grouped ?? room.grouped })
}

export function createRoomRuntime(options = {}) {
  const { defaults = DEFAULT_ROOM, configure = {}, setTimerPrecision = () => {},
    dedicated = false, maxRooms = Infinity } = options
  const roomCode = (options.roomCode ?? '').trim().toUpperCase()
  if (roomCode && !roomCodePattern.test(roomCode)) throw new Error('ROOM_CODE 需要 6 位英文字母或数字')
  const defaultRoom = { ...defaults }
  settings(defaultRoom, configure)
  const rooms = new Map()
  let shuttingDown = false
  const send = (client, message) => {
    if (client?.readyState !== 1) return
    const count = message.frame?.trails.length ?? 0
    if (client.trailBatches && (count > TRAILS_PER_BATCH || (client.packedTrails && count > 0))) {
      client.sendBatches(splitFrame(message, client.packedTrails))
    } else client.send(JSON.stringify(message))
  }
  function roomState(room) {
    return { code: room.code, host: room.host, arena: room.arena, rules: room.rules, grouped: room.grouped,
      players: [...room.players.values()].map(p => p.client ? p.driver : { ...p.driver, offline: true }),
      active: !!room.match, canRename: !room.match, bots: room.bots, difficulty: room.difficulty }
  }
  function announce(room) {
    for (const seat of room.players.values()) send(seat.client, { kind: 'lobby', lobby: roomState(room) })
  }
  function broadcastStart(room, restarted = false) {
    const frame = room.match.snapshot()
    for (const seat of room.players.values()) {
      seat.lastTrail = frame.trailCursor
      seat.lastEvent = 0
      seat.lastTick = frame.tick
      seat.victoryRound = 0
      if (seat.client?.readyState === 1) {
        send(seat.client, { kind: 'started', arena: room.arena, rules: room.rules, frame, restarted })
      } else room.match.setConnected(seat.driver.id, false)
    }
  }
  function attach(room, seat, client) {
    seat.client?.close(SEAT_REPLACED_CLOSE_CODE, 'Replaced')
    clearTimeout(seat.timeout)
    seat.client = client
    client.room = room
    client.seat = seat
    room.match?.setConnected(seat.driver.id, true)
    send(client, { kind: 'joined', id: seat.driver.id, token: seat.token, lobby: roomState(room), compactInput: true })
    if (room.match) {
      const frame = room.match.snapshot()
      seat.victoryRound = frame.victory ? frame.round : 0
      send(client, { kind: 'started', arena: room.arena, rules: room.rules, frame })
      seat.lastTick = frame.tick
      seat.lastTrail = frame.trailCursor ?? frame.trails.at(-1)?.id ?? frame.removedThrough
      seat.lastEvent = frame.events.at(-1)?.id ?? 0
    }
    announce(room)
  }
  function remove(room, seat) {
    room.players.delete(seat.driver.id)
    room.match?.withdraw(seat.driver.id)
    if (!room.players.size) { rooms.delete(room.code); return }
    if (seat.driver.id === room.host) {
      room.host = [...room.players.values()].find(p => p.client)?.driver.id ?? room.players.keys().next().value
    }
    announce(room)
  }
  function connect(client) {
    client.on('error', () => {})
    client.on('message', buffer => {
      if (shuttingDown) return
      try {
        const data = JSON.parse(buffer.toString())
        if (data.kind === 'create' && !client.local && !dedicated) throw new Error('只有房主可以创建房间')
        const { room, seat } = client
        if (data.kind === 'ping') { send(client, { kind: 'pong', at: data.at }); return }
        if (data.kind === 'create' || data.kind === 'join' || data.kind === 'resume') {
          if (seat) throw new Error('已在房间中')
          client.rosterFrames = data.rosterFrames === true && client.protocol === COMPACT_FRAME_PROTOCOL
          client.trailBatches = data.trailBatches === true && !!client.sendBatches
          client.packedTrails = !client.local && client.rosterFrames && client.trailBatches && data.packedTrails === true
          if (data.kind === 'resume') {
            const existing = rooms.get(String(data.code).toUpperCase())
            const existingSeat = existing && [...existing.players.values()].find(p => p.token === data.token)
            if (!existingSeat) { send(client, { kind: 'expired' }); return }
            attach(existing, existingSeat, client)
            return
          }
          const raw = data.code ?? ''
          if (typeof raw !== 'string' || (raw && !roomCodePattern.test(raw))) throw new Error('房间号需要 6 位英文字母或数字')
          const requested = raw.toUpperCase()
          if (dedicated && roomCode && requested !== roomCode) throw new Error('此服务器使用固定房间号，请向服主确认')
          let target = rooms.get(requested)
          // A fixed server room opens on first join and is reclaimed when empty.
          if (data.kind === 'create' || (dedicated && roomCode && !target)) {
            let code = roomCode || requested
            if (code && rooms.has(code)) throw new Error('房间号已被占用，请换一个或直接加入')
            if (rooms.size >= maxRooms) throw new Error('服务器房间已满，请稍后再试')
            if (!code) {
              do { code = randomRoomCode() } while (rooms.has(code))
            }
            target = { ...defaultRoom, code, players: new Map() }
            settings(target, data)
            rooms.set(code, target)
          }
          if (!target) throw new Error('房间不存在，请检查房间号')
          if (target.match) throw new Error('比赛已开始，请等待房主返回房间')
          if (target.players.size >= 8) throw new Error('房间已满，最多容纳 8 名车手')
          const id = randomHex(6)
          const position = [...Array(8).keys()].find(team => ![...target.players.values()].some(p => p.driver.team === team)) ?? 0
          const usedColors = new Set([...target.players.values()].map(p => p.driver.color))
          const color = validColor(data.color) && !usedColors.has(data.color) ? data.color : colorSlots.find(index => !usedColors.has(index))
          const nextSeat = { driver: { id, name: driverName(data.name) || '车手', team: position, color },
            victory: victoryClips(data.victory), token: randomHex(24), lastTrail: 0, lastEvent: 0 }
          target.host ??= id
          target.players.set(id, nextSeat)
          attach(target, nextSeat, client)
          return
        }
        if (!room || !seat || seat.client !== client) return
        if (data.kind === 'leave') { remove(room, seat); client.room = client.seat = undefined; return }
        if (data.kind === 'input') { room.match?.input(seat.driver.id, data.input); return }
        if (data.kind === 'victory') {
          const next = victoryClips(data.victory)
          if (!next.length && data.victory !== null && !(Array.isArray(data.victory) && !data.victory.length)) return
          if (next.length === seat.victory.length && next.every((clip, i) =>
            clip.url === seat.victory[i].url && clip.start === seat.victory[i].start && clip.seconds === seat.victory[i].seconds
            && clip.name === seat.victory[i].name)) return
          seat.victory = next
          room.match?.setVictory(seat.driver.id, next)
          return
        }
        if (data.kind === 'compact-input') {
          const input = unpackInput(data.input)
          if (input) room.match?.input(seat.driver.id, input)
          return
        }
        if (data.kind === 'rename' && !room.match) {
          const name = driverName(data.name)
          if (!name) throw new Error('请输入车手昵称')
          if (name === seat.driver.name) return
          seat.driver.name = name
          announce(room)
          return
        }
        if (data.kind === 'color' && !room.match && validColor(data.color)) {
          if ([...room.players.values()].some(p => p !== seat && p.driver.color === data.color)) {
            announce(room)
            throw new Error('该颜色已被其他车手选用')
          }
          seat.driver.color = data.color
          announce(room)
          return
        }
        if (data.kind === 'team' && !room.match && Number.isInteger(data.team) && data.team >= 0 && data.team < 8) {
          const target = data.id && room.host === seat.driver.id ? room.players.get(data.id) : seat
          if (target) target.driver.team = data.team
          announce(room)
          return
        }
        if (room.host !== seat.driver.id) return
        if (data.kind === 'restart') {
          if (!room.match?.restartRound(data.round)) throw new Error('本局已结束，请重新选择要重开的局')
          broadcastStart(room, true)
          return
        }
        if (data.kind === 'configure' && !room.match) { settings(room, data); announce(room); return }
        if (data.kind === 'start' && !room.match) {
          if (data.settings) settings(room, data.settings)
          const drivers = [...room.players.values()].map((p, i) => ({ ...p.driver, team: room.grouped ? p.driver.team : i }))
          const botCount = Math.min(room.bots, 8 - drivers.length)
          const humans = drivers.length
          for (let i = 0; i < botCount; i++) {
            const leastUsed = [...Array(4).keys()].sort((a, b) => drivers.filter(p => p.team === a).length - drivers.filter(p => p.team === b).length)[0]
            const color = colorSlots.find(index => !drivers.some(driver => driver.color === index))
            drivers.push({ id: 'bot-' + i, name: 'AI ' + (i + 1), team: room.grouped ? leastUsed : humans + i, color, bot: room.difficulty })
          }
          if (new Set(drivers.map(p => p.team)).size < 2) throw new Error('至少需要两支队伍，请邀请玩家或加入 AI')
          room.match = new Match({ arena: room.arena, drivers, rules: room.rules })
          for (const p of room.players.values()) room.match.setVictory(p.driver.id, p.victory)
          startMatchTimer()
          announce(room)
          broadcastStart(room)
          return
        }
        if (data.kind === 'reset' && room.match?.phase === 'finished') {
          room.match = undefined
          announce(room)
        }
      } catch (error) {
        send(client, { kind: 'error', message: error instanceof SyntaxError ? '消息格式无效' : error.message })
      }
    })
    client.on('close', () => {
      const { room, seat } = client
      if (shuttingDown || !seat || seat.client !== client) return
      seat.client = undefined
      room.match?.setConnected(seat.driver.id, false)
      seat.timeout = setTimeout(() => remove(room, seat), PHYSICS.reconnectMs)
      announce(room)
    })
  }
  const stepMs = 1000 / TICK_HZ
  let matchTimer
  let last = 0
  let lag = 0
  function startMatchTimer() {
    setTimerPrecision(true)
    if (matchTimer) return
    last = performance.now()
    lag = 0
    matchTimer = setInterval(tickMatches, Math.max(1, Math.floor(stepMs / 2)))
    matchTimer.unref?.()
  }
  function tickMatches() {
    const now = performance.now()
    lag = Math.min(lag + now - last, stepMs * 6)
    last = now
    const steps = Math.floor(lag / stepMs)
    if (!steps) return
    lag -= steps * stepMs
    let hasActiveMatch = false
    let needsFinalDelivery = false
    for (const room of rooms.values()) {
      const match = room.match
      if (!match) continue
      for (let i = 0; i < steps && match.phase !== 'finished'; i++) match.step()
      hasActiveMatch ||= match.phase !== 'finished'
      const snapshots = new Map()
      for (const seat of room.players.values()) {
        if (seat.client?.readyState !== 1 || seat.lastTick === match.tick) continue
        // A timer callback may advance several ticks across a send boundary.
        const period = TICK_HZ / (seat.client.local ? SNAPSHOT_HZ : PEER_SNAPSHOT_HZ)
        if (match.phase !== 'finished' && Math.floor(match.tick / period) === Math.floor(seat.lastTick / period)) continue
        if (seat.client.bufferedAmount > 96_000) {
          needsFinalDelivery ||= match.phase === 'finished'
          continue
        }
        // Send the winning URL once over the reliable channel, not at snapshot rate.
        const sentVictory = match.phase === 'break' && seat.victoryRound === match.round
        const key = seat.lastTrail + ':' + seat.lastEvent + ':' + seat.lastTick + (sentVictory ? ':v' : '')
        let payload = snapshots.get(key)
        if (!payload) {
          const frame = match.snapshot(seat.lastTrail, seat.lastEvent, seat.lastTick)
          if (sentVictory) delete frame.victory
          payload = { frame, trailCursor: frame.trailCursor ?? seat.lastTrail, eventCursor: frame.events.at(-1)?.id ?? seat.lastEvent }
          snapshots.set(key, payload)
        }
        if (seat.client.trailBatches && payload.frame.trails.length > TRAILS_PER_BATCH) {
          send(seat.client, { kind: 'frame', frame: payload.frame })
        } else {
          const format = seat.client.packedTrails ? 'peer' : 'roster'
          const text = seat.client.rosterFrames
            ? (payload[format] ??= JSON.stringify({ kind: 'compact-frame', roster: true, frame: packRosterFrame(payload.frame, seat.client.packedTrails) }))
            : seat.client.protocol === COMPACT_FRAME_PROTOCOL
              ? (payload.compact ??= JSON.stringify({ kind: 'compact-frame', frame: packFrame(payload.frame) }))
              : (payload.json ??= JSON.stringify({ kind: 'frame', frame: payload.frame }))
          seat.client.send(text)
        }
        if (payload.frame.victory) seat.victoryRound = match.round
        seat.lastTrail = payload.trailCursor
        seat.lastEvent = payload.eventCursor
        seat.lastTick = match.tick
      }
    }
    if (!hasActiveMatch) {
      setTimerPrecision(false)
      if (!needsFinalDelivery) {
        clearInterval(matchTimer)
        matchTimer = undefined
      }
    }
  }

  function close() {
    shuttingDown = true
    clearInterval(matchTimer)
    setTimerPrecision(false)
    for (const room of rooms.values()) {
      for (const seat of room.players.values()) clearTimeout(seat.timeout)
    }
    rooms.clear()
  }
  return { connect, close }
}
