import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { get } from 'node:https'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import assert from 'node:assert/strict'
import WebSocket from 'ws'
import { TICK_HZ } from '../src/config/defaults.ts'
import { COMPACT_FRAME_PROTOCOL, packInput, riderIdentity, unpackFrame, unpackRosterFrame } from '../src/shared/wire.ts'
async function reservePort() {
  for (;;) {
    const listener = createServer()
    const port = 20000 + Math.floor(Math.random() * 20000)
    listener.listen(port, '127.0.0.1')
    try { await once(listener, 'listening') }
    catch (error) { if (error.code === 'EADDRINUSE' || error.code === 'EACCES') continue; throw error }
    listener.close()
    await once(listener, 'close')
    return port
  }
}
class Peer {
  constructor(origin, ca, protocols = []) {
    this.ws = new WebSocket(origin.replace(/^http/, 'ws') + '/match', protocols, { origin, ca })
    this.messages = []
    this.drivers = []
    this.ws.on('error', () => {})
    this.ws.on('message', data => {
      const message = JSON.parse(data)
      if (message.kind === 'started') this.drivers = message.frame.riders.map(riderIdentity)
      this.messages.push(message.kind === 'compact-frame'
        ? { kind: 'frame', roster: message.roster, frame: message.roster ? unpackRosterFrame(message.frame, this.drivers) : unpackFrame(message.frame) }
        : message)
    })
  }
  async send(message) {
    if (this.ws.readyState === WebSocket.CONNECTING) await once(this.ws, 'open')
    this.ws.send(JSON.stringify(message))
  }
  async expect(kind, predicate = () => true) {
    const until = performance.now() + 8000
    while (performance.now() < until) {
      const index = this.messages.findIndex(message => message.kind === kind && predicate(message))
      if (index >= 0) return this.messages.splice(index, 1)[0]
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.fail('Timed out waiting for ' + kind + '. Seen ' + this.messages.map(m => m.kind).join(', '))
  }
}
test('LAN production server reconnects a seat and starts mixed and eight-player rooms', { skip: !existsSync('dist/index.html'), timeout: 35000 }, async t => {
  const port = await reservePort()
  const origin = 'http://127.0.0.1:' + port
  const testConfig = join(mkdtempSync(join(tmpdir(), 'deadline-lan-test-')), 'server.json')
  writeFileSync(testConfig, '{}')
  const server = spawn(process.execPath, ['server/index.mjs'], {
    env: { ...process.env, PORT: String(port), DEADLINE_CONFIG: testConfig }, stdio: 'pipe',
  })
  const peers = []
  t.after(() => { for (const peer of peers) peer.ws.terminate(); server.kill() })
  const connect = (protocols) => { const peer = new Peer(origin, undefined, protocols); peers.push(peer); return peer }
  let serverOutput = ''
  server.stdout.on('data', body => { serverOutput += body })
  server.stderr.on('data', body => { serverOutput += body })
  const until = performance.now() + 5000
  for (;;) {
    try { assert.ok((await fetch(origin + '/api/server')).ok); break }
    catch (error) {
      if (performance.now() > until) throw new Error(serverOutput, { cause: error })
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  assert.equal((await fetch(origin + '/')).status, 200)
  assert.equal((await fetch(origin + '/art/manifest.json')).status, 200)
  assert.equal((await fetch(origin + '/sw.js')).status, 200)
  const rules = { rounds: 1, lives: 1, shrinkStart: 0, shrinkDuration: 0, shrinkHold: 0, shrinkSpeed: 100, outsideTime: .2 }
  const host = connect()
  await host.send({ kind: 'create', name: 'Alice', color: 4, rules })
  const joined = await host.expect('joined')
  const guest = connect()
  await guest.send({ kind: 'join', name: 'Bob', color: 4, code: joined.lobby.code })
  const second = await guest.expect('joined')
  assert.notEqual(second.lobby.players.find(r => r.id === second.id).color, 4)
  await guest.send({ kind: 'color', color: 7 })
  await host.expect('lobby', m => m.lobby.players.find(r => r.id === second.id)?.color === 7)
  await host.send({ kind: 'start' })
  const firstMatch = await host.expect('started')
  assert.equal(firstMatch.frame.riders.length, 2)
  assert.equal(new Set(firstMatch.frame.riders.map(r => r.team)).size, 2)
  assert.deepEqual(firstMatch.frame.riders.map(r => r.color), [4, 7])
  await host.expect('frame', m => m.frame.tick > TICK_HZ)
  const firstSecond = host.messages.filter(m => m.kind === 'frame' && m.frame.tick > 0 && m.frame.tick <= TICK_HZ)
  t.diagnostic(`${firstSecond.length} snapshots received during the first simulated second`)
  assert.ok(firstSecond.length >= TICK_HZ * .8, `Only ${firstSecond.length} snapshots arrived in ${TICK_HZ} simulation ticks`)
  await guest.expect('started')
  guest.ws.terminate()
  const retry = connect()
  await retry.send({ kind: 'resume', code: joined.lobby.code, token: second.token })
  assert.equal((await retry.expect('joined')).id, second.id)
  assert.equal((await retry.expect('started')).frame.full, true)
  await retry.send({ kind: 'ping', at: 123 })
  assert.equal((await retry.expect('pong')).at, 123)
  await host.expect('frame', m => m.frame.phase === 'finished')
  for (const peer of [host, retry]) {
    const events = peer.messages.filter(m => m.kind === 'frame').flatMap(m => m.frame.events)
    assert.equal(events.length, 2, 'one event per elimination even across many subsequent frames')
    assert.equal(new Set(events.map(event => event.id)).size, 2)
  }
  await host.send({ kind: 'reset' })
  await host.expect('lobby', m => !m.lobby.active && m.lobby.players.length === 2)
  await host.send({ kind: 'configure', grouped: true, bots: 1 })
  await host.send({ kind: 'team', id: second.id, team: 0 })
  await host.expect('lobby', m => m.lobby.grouped && m.lobby.players.every(r => r.team === 0))
  await host.send({ kind: 'start' })
  const grouped = await host.expect('started')
  assert.equal(grouped.frame.riders.length, 3)
  assert.equal(grouped.frame.riders.find(r => r.id === second.id).team, 0)
  assert.notEqual(grouped.frame.riders.find(r => r.bot).team, 0)

  await host.expect('frame', m => m.frame.phase === 'finished')
  await host.send({ kind: 'reset' })
  await host.expect('lobby', m => !m.lobby.active && m.lobby.players.length === 2)
  const extra = await Promise.all(Array.from({ length: 6 }, async (_, index) => {
    const peer = connect([COMPACT_FRAME_PROTOCOL])
    await peer.send({ kind: 'join', name: '车手 ' + (index + 3), code: joined.lobby.code, rosterFrames: index === 1 })
    const { id, token } = await peer.expect('joined')
    return { peer, id, token }
  }))
  const ninth = connect()
  await ninth.send({ kind: 'join', name: '候补', code: joined.lobby.code })
  assert.match((await ninth.expect('error')).message, /已满/)
  for (const [index, player] of extra.entries()) {
    await host.send({ kind: 'team', id: player.id, team: 1 + Math.floor(index / 2) })
  }
  await host.expect('lobby', m => m.lobby.players.length === 8
    && extra.every((p, index) => m.lobby.players.find(r => r.id === p.id)?.team === 1 + Math.floor(index / 2)))
  const reserved = extra.at(-1)
  const lobbyDrop = once(reserved.peer.ws, 'close')
  reserved.peer.ws.terminate()
  await lobbyDrop
  await host.send({ kind: 'start', settings: { rules: { shrinking: false, lives: 999, spawnProtection: 2 } } })
  const fullRoom = await host.expect('started', m => m.frame.riders.length === 8)
  assert.deepEqual(fullRoom.frame.riders.map(r => r.team).sort(), [0, 0, 1, 1, 2, 2, 3, 3])
  assert.equal(new Set(fullRoom.frame.riders.map(r => r.color)).size, 8)
  assert.ok(fullRoom.frame.riders.every(r => !r.bot))
  reserved.peer = connect([COMPACT_FRAME_PROTOCOL])
  await reserved.peer.send({ kind: 'resume', code: joined.lobby.code, token: reserved.token, rosterFrames: true })
  assert.equal((await reserved.peer.expect('joined')).id, reserved.id)
  assert.ok((await reserved.peer.expect('started')).frame.riders.some(r => r.id === reserved.id))
  const firstFrames = await Promise.all(extra.map(({ peer, id }) => peer.expect('frame',
    m => m.frame.riders.length === 8 && m.frame.riders.some(r => r.id === id))))
  assert.equal(firstFrames.at(-1).roster, true)
  assert.ok(extra.every(({ peer }) => peer.ws.protocol === COMPACT_FRAME_PROTOCOL))
  const snapshot = await extra[0].peer.expect('frame', m => m.frame.tick > 10)
  const legacy = await host.expect('frame', m => m.frame.riders.length === 8 && m.frame.tick === snapshot.frame.tick)
  const roster = await extra[1].peer.expect('frame', m => m.roster === true && m.frame.tick === snapshot.frame.tick)
  assert.deepEqual(snapshot.frame, legacy.frame)
  assert.deepEqual(roster.frame, legacy.frame)

  const guestRider = message => message.frame.riders.find(r => r.id === second.id)
  await retry.send({ kind: 'input', input: { steer: .2, throttle: 1, brake: 0, auto: false, seq: 40 } })
  const driving = await host.expect('frame', message => message.frame.riders.length === 8 && guestRider(message)?.ack === 40
    && guestRider(message).speed > 10 && guestRider(message).powertrain?.load === 1)
  const dropped = once(retry.ws, 'close')
  retry.ws.terminate()
  await dropped
  const coasting = await host.expect('frame', message => message.frame.tick > driving.frame.tick
    && guestRider(message)?.alive && guestRider(message).powertrain?.load === 0)
  assert.equal(guestRider(coasting).ack, 40)
  const restored = connect([COMPACT_FRAME_PROTOCOL])
  await restored.send({ kind: 'resume', code: joined.lobby.code, token: second.token })
  const resumed = await restored.expect('joined')
  assert.equal(resumed.id, second.id)
  assert.equal(resumed.compactInput, true)
  const reload = await restored.expect('started')
  assert.equal(reload.frame.full, true)
  const afterResume = await restored.expect('frame', message => message.frame.tick >= reload.frame.tick + 12)
  assert.equal(guestRider(afterResume).powertrain.load, 0, 'old throttle stays released after rejoin')
  assert.equal(guestRider(afterResume).ack, 40)
  await restored.send({ kind: 'compact-input', input: packInput({ steer: -.2, throttle: .7, brake: 0, auto: false, seq: 41 }) })
  await restored.expect('frame', message => guestRider(message)?.ack === 41 && guestRider(message).powertrain?.load === .7)
  const closes = once(restored.ws, 'close')
  server.kill()
  await closes
})

test('trusted HTTPS serves the app and its matching WSS room', { skip: !existsSync('dist/index.html') }, async t => {
  const gitOpenSsl = 'C:/Program Files/Git/usr/bin/openssl.exe'
  const openssl = process.env.OPENSSL_PATH ?? (existsSync(gitOpenSsl) ? gitOpenSsl : 'openssl')
  const directory = mkdtempSync(join(tmpdir(), 'deadline-tls-test-'))
  const key = join(directory, 'key.pem'), cert = join(directory, 'cert.pem')
  const generated = spawnSync(openssl, ['req', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert],
    { windowsHide: true, env: process.env })
  if (generated.error?.code === 'ENOENT') { t.skip('OpenSSL unavailable'); return }
  assert.equal(generated.status, 0, generated.stderr?.toString())
  const port = await reservePort()
  let httpsPort = await reservePort()
  while (httpsPort === port) httpsPort = await reservePort()
  const config = join(directory, 'server.json')
  writeFileSync(config, JSON.stringify({ port, bind: '127.0.0.1', room: { arena: 'relay', bots: 2 },
    rules: { lives: 12, minimumSpeed: 31 }, tls: { port: httpsPort, host: '127.0.0.1', key, cert } }))
  const server = spawn(process.execPath, ['server/index.mjs'], {
    env: { ...process.env, DEADLINE_CONFIG: config, PORT: String(port) }, stdio: 'pipe',
  })
  t.after(() => server.kill())
  const ca = readFileSync(cert)
  const origin = 'https://127.0.0.1:' + httpsPort
  const deadline = performance.now() + 5000
  for (;;) {
    try {
      const details = await new Promise((resolve, reject) => {
        get(origin + '/api/server', { ca }, response => {
          let text = ''
          response.setEncoding('utf8')
          response.on('data', chunk => { text += chunk })
          response.on('end', () => resolve(JSON.parse(text)))
        }).on('error', reject)
      })
      assert.deepEqual(details.lanUrls, [origin])
      break
    } catch (error) {
      if (performance.now() > deadline) throw error
      await new Promise(resolve => setTimeout(resolve, 80))
    }
  }
  const httpOrigin = 'http://127.0.0.1:' + port
  assert.deepEqual((await (await fetch(httpOrigin + '/api/server')).json()).lanUrls, [httpOrigin])
  const peer = new Peer(origin, ca)
  t.after(() => peer.ws.terminate())
  await peer.send({ kind: 'create', name: 'TLS racer' })
  const joined = await peer.expect('joined')
  assert.equal(joined.lobby.arena, 'relay')
  assert.equal(joined.lobby.bots, 2)
  assert.equal(joined.lobby.rules.lives, 12)
  assert.equal(joined.lobby.rules.minimumSpeed, 31)
  await peer.send({ kind: 'start', settings: { rules: { minimumSpeed: 36 } } })
  assert.equal((await peer.expect('started')).rules.minimumSpeed, 36)
})

