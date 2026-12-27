import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import test from 'node:test'
import WebSocket from 'ws'
import { createDeadlineServer } from '../server/index.mjs'
import { createRoomRuntime } from '../src/shared/rooms.mjs'
import { PHYSICS } from '../src/config/defaults.ts'
import { candidateStage } from '../src/client/directPeer.ts'
import { serverAddress } from '../src/client/serverAddress.ts'
import { COMPACT_FRAME_PROTOCOL, packRosterFrame, splitFrame, TrailAssembly, TRAILS_PER_BATCH, unpackRosterFrame } from '../src/shared/wire.ts'

async function dedicated(t, options) {
  const { server, close } = createDeadlineServer(options)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(close)
  const address = serverAddress('127.0.0.1:' + server.address().port, false)
  return async (kind, code) => {
    const ws = new WebSocket(address, COMPACT_FRAME_PROTOCOL)
    await once(ws, 'open')
    const reply = once(ws, 'message')
    ws.send(JSON.stringify({ kind, code }))
    return JSON.parse((await reply)[0])
  }
}

test('only the host can restart a room, every connected seat gets a fresh grid and reconnects keep their seat', t => {
  const runtime = createRoomRuntime({ dedicated: true })
  t.after(runtime.close)
  function client(kind, token) {
    const messages = []
    const socket = Object.assign(new EventEmitter(), { readyState: 1, send: text => messages.push(JSON.parse(text)) })
    runtime.connect(socket)
    const send = data => socket.emit('message', JSON.stringify(data))
    send({ kind, code: 'RACE01', token })
    return { send, messages, socket, joined: messages[0] }
  }
  const host = client('create'), guest = client('join')
  host.send({ kind: 'rename', name: '  领航  ', id: guest.joined.id })
  guest.send({ kind: 'rename', name: '追风' })
  assert.deepEqual(host.messages.at(-1).lobby.players.map(p => p.name), ['领航', '追风'])
  assert.deepEqual(guest.messages.at(-1), host.messages.at(-1))
  guest.send({ kind: 'rename', name: '   ' })
  assert.equal(guest.messages.at(-1).kind, 'error')
  host.send({ kind: 'start', settings: { bots: 1 } })
  const start = host.messages.at(-1)
  assert.equal(start.kind, 'started')
  assert.deepEqual(start.frame.riders.slice(0, 2).map(p => p.name), ['领航', '追风'])
  guest.send({ kind: 'rename', name: '新名字' })
  const restart = { kind: 'restart', round: 1 }
  guest.send(restart)
  assert.equal(host.messages.at(-1), start)
  host.send({ ...restart, round: 2 })
  assert.equal(host.messages.at(-1).kind, 'error')
  host.send(restart)
  const retry = host.messages.at(-1)
  assert.equal(retry.restarted, true)
  assert.deepEqual(guest.messages.at(-1), retry)
  assert.deepEqual(retry.frame.riders, start.frame.riders)
  assert.equal(retry.frame.phaseLeft, PHYSICS.countdown)
  assert.equal(retry.frame.full, true)
  guest.socket.emit('close')
  host.send(restart)
  const resumed = client('resume', guest.joined.token)
  assert.equal(resumed.joined.id, guest.joined.id)
  assert.equal(resumed.joined.lobby.players.find(p => p.id === guest.joined.id).name, '追风')
  assert.deepEqual(resumed.messages.find(m => m.kind === 'started').frame, host.messages.findLast(m => m.restarted).frame)
})

test('dedicated rooms isolate custom and generated six-character codes', { timeout: 5000 }, async t => {
  const enter = await dedicated(t, { maxRooms: 2 })
  assert.equal((await enter('create', '00abc9')).lobby.code, '00ABC9')
  assert.equal((await enter('create', '00ABC9')).kind, 'error')
  assert.equal((await enter('join', '00ABC9')).lobby.players.length, 2)
  assert.equal((await enter('create', '123456abcdef1234')).kind, 'error')
  const other = await enter('create')
  assert.match(other.lobby.code, /^[A-Z0-9]{6}$/)
  assert.equal(other.lobby.players.length, 1)
  assert.equal((await enter('create')).kind, 'error')
})

test('a fixed server opens its configured room on first join', { timeout: 5000 }, async t => {
  const enter = await dedicated(t, { roomCode: '001234' })
  assert.equal((await enter('create', '123456')).kind, 'error')
  const owner = await enter('join', '001234')
  assert.equal(owner.lobby.host, owner.id)
  assert.equal((await enter('join', '001234')).lobby.players.length, 2)
})

test('rooms prefer LAN then IPv6 and isolate IPv6 retries from IPv4 and relay candidates', () => {
  const stage = (ip, type = 'host', retry = false) => candidateStage(`candidate:1 1 udp 2113937151 ${ip} 43210 typ ${type}`, retry)
  for (const ip of ['peer.local', '192.168.2.1', '172.31.0.2', 'fd00::2', 'fe80::1']) assert.equal(stage(ip), 0)
  for (const type of ['host', 'srflx']) {
    assert.equal(stage('2001:db8::1', type), 1)
    assert.equal(stage('2001:db8::1', type, true), 1)
    for (const ip of ['203.0.113.5', '::ffff:203.0.113.5', 'peer.local']) assert.equal(stage(ip, type, true), -1)
  }
  assert.equal(stage('203.0.113.5'), 2)
  assert.equal(stage('203.0.113.5', 'srflx'), 3)
  assert.equal(stage('2001:db8::1', 'relay'), -1)
  assert.equal(stage('peer.local', 'host\r\na=sendrecv'), -1)
})

test('a reconnect rebuilds long walls in order before accepting the next delta', () => {
  const p = { x: 15.625, y: 3, z: 2, up: { x: 0, y: 1, z: 0 }, right: { x: 1, y: 0, z: 0 } }
  const trails = Array.from({ length: TRAILS_PER_BATCH * 2 + 1 }, (_, i) =>
    ({ id: i + 1, owner: 'a', team: 0, until: 200, a: p, b: { ...p, z: 4 } }))
  const frame = { tick: 100, full: true, trails, trailCursor: trails.length, removedOwners: { b: 54 } }
  const packets = Array.from(splitFrame({ kind: 'started', frame }), text => JSON.parse(text))
  const last = packets.pop()
  const receiver = new TrailAssembly()
  assert.equal(new TrailAssembly().append(packets[1]), false)
  for (const packet of packets) assert.ok(receiver.append(packet))
  assert.ok(receiver.finish(last.frame, last.trailCount))
  assert.deepEqual(last.frame, frame)
  assert.ok(receiver.finish({ tick: 104, trails: [] }))
  const partial = new TrailAssembly()
  partial.append(packets[0])
  assert.equal(partial.finish({ tick: 100, trails: [] }, trails.length), false)
})

test('banked walls match at the seam between a packed reconnect and the next delta', () => {
  const p = { x: -7.3220567, y: 3, z: 2, up: { x: .6, y: .8, z: 0 }, right: { x: .8, y: -.6, z: 0 } }
  const trail = { id: 14, owner: 'r', color: 5, team: 0, until: 500, a: p, b: { ...p, z: 4 } }
  const frame = { tick: 100, riders: [], trails: [trail] }
  const [batch, end] = Array.from(splitFrame({ kind: 'started', frame }, true), JSON.parse)
  const receiver = new TrailAssembly()
  assert.ok(receiver.append(batch) && receiver.finish(end.frame, end.trailCount))
  const packed = packRosterFrame({ ...frame, trails: [{ ...trail, id: 15, a: trail.b, b: p }] }, true)
  const [next] = unpackRosterFrame(JSON.parse(JSON.stringify(packed)), []).trails
  assert.deepEqual(next.a, end.frame.trails[0].b)
  assert.deepEqual(next.a.up, p.up)
  assert.equal(next.color, 5)
  assert.ok(Math.abs(next.a.x - p.x) < .00001)
  assert.equal(packRosterFrame(frame).trails[0].a.x, -7.3220567)
})
