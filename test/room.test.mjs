import assert from 'node:assert/strict'
import test from 'node:test'
import { candidateStage } from '../src/client/directPeer.ts'
import { packRosterFrame, splitFrame, TrailAssembly, TRAILS_PER_BATCH, unpackRosterFrame } from '../src/shared/wire.ts'

test('rooms prefer LAN, then public hosts and STUN mappings, and exclude relays', () => {
  const stage = (ip, type = 'host') => candidateStage(`candidate:1 1 udp 2113937151 ${ip} 43210 typ ${type}`)
  for (const ip of ['peer.local', '192.168.2.1', '172.31.0.2', 'fd00::2', 'fe80::1']) assert.equal(stage(ip), 0)
  for (const ip of ['203.0.113.5', '2001:db8::1']) {
    assert.equal(stage(ip), 1)
    assert.equal(stage(ip, 'srflx'), 2)
    assert.equal(stage(ip, 'relay'), -1)
  }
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
