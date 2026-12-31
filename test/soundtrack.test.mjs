import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { clipMedia } from '../src/client/linkAudio.ts'
import { inspectAudio } from '../src/client/audioRange.ts'
import { snapSelection } from '../src/client/musicTimeline.ts'
import { PHYSICS, DEFAULT_RULES, TICK_HZ } from '../src/config/defaults.ts'
import { victoryClip, victoryClips, readSong, readSoundtrack, shareableMusic, musicUrl } from '../src/shared/soundtrack.ts'
import { Match } from '../src/shared/simulation.ts'
import { packRosterFrame, unpackRosterFrame } from '../src/shared/wire.ts'

const url = 'https://music.example.org/track.mp3?v=2'
const clip = { url, start: 20.3 }
const song = { ...clip, duration: 170 }

test('legacy music settings migrate and lists are validated and bounded independently', () => {
  assert.deepEqual(readSoundtrack({ background: song, victory: song }),
    { background: [{ url, duration: 170 }], victory: [song] })
  const list = Array.from({ length: 12 }, (_, start) => ({ ...song, start, url: url + '&n=' + start }))
  const settings = readSoundtrack({ background: list, victory: list })
  assert.equal(settings.background.length, 10)
  assert.equal(settings.victory.length, 5)
  assert.deepEqual(victoryClips(list), list.slice(0, 5).map(({ url, start }) => ({ url, start })))
  assert.deepEqual(readSoundtrack({ victory: [null, { ...song, start: 169 }, song] }).victory, [song])
  const named = { ...song, name: '  夜航  ' }
  assert.equal(readSoundtrack({ victory: named }).victory[0].name, '夜航')
  assert.deepEqual(victoryClips([named]), [{ ...clip, name: '夜航' }])
})

test('either edge can snap to the playhead, without snapping past the track boundaries', () => {
  assert.equal(snapSelection(45.7, 45.3, 120, 1000), 45.3)
  assert.equal(snapSelection(37.5, 45.3, 120, 1000), 37.8)
  assert.equal(snapSelection(41, 45.3, 120, 1000), undefined)
  assert.equal(snapSelection(0, 7.4, 120, 1000), undefined)
  assert.equal(snapSelection(112.5, 112.6, 120, 1000), undefined)
  assert.equal(snapSelection(42, 45.3, 120, 1000, 3.3), 42)
})

test('custom lengths survive local and network validation without changing the full track duration', () => {
  const short = { ...song, start: .1, seconds: .2, duration: .3 }
  assert.deepEqual(readSoundtrack({ victory: [short] }).victory, [short])
  assert.deepEqual(victoryClips([short]), [{ url, start: .1, seconds: .2 }])
  assert.deepEqual(readSoundtrack({ victory: [{ ...short, start: .2 }] }).victory, [])
  for (const seconds of [0, .01, -4, 7.6, null, '4', Infinity, NaN]) assert.equal(victoryClip({ ...clip, seconds }), undefined)
  assert.deepEqual(victoryClip({ ...clip, seconds: 7.5 }), clip)
  assert.equal(victoryClip({ ...clip, seconds: .1 }).seconds, .1)
})

test('direct links are canonicalized, private metadata and invalid URLs are ignored', () => {
  const value = { ...song, cookie: 'sensitive', url: '  ' + url + '#t=2,5' }
  assert.deepEqual(victoryClip(value), clip)
  assert.deepEqual(readSong(value), { url, duration: 170 })
  for (const start of [NaN, -1, Infinity, 86400, '2', null]) assert.equal(victoryClip({ ...clip, start }), undefined)
  for (const url of ['relative.mp3', 'data:audio/mpeg,1', 'file:///test.mp3', 'https://user:pass@site.com/test.mp3', 'https://', 123]) {
    assert.equal(musicUrl(url), undefined)
    assert.equal(victoryClip({ ...clip, url }), undefined)
  }
  assert.equal(readSong({ ...song, duration: Infinity }), undefined)
  assert.deepEqual(readSong({ url, duration: 4 }), { url, duration: 4 })
})

test('room links exclude private services and accept public audio and same-site test files', () => {
  const origin = 'http://127.0.0.1:4358'
  for (const address of ['http://example.org/x.mp3', 'https://127.1/a', 'https://localhost/a', 'https://a.localhost/x',
    'https://192.168.2.1/', 'https://169.254.169.254/a', 'https://[::1]/a', origin + '/api/get']) {
    assert.equal(shareableMusic(address, origin), false)
  }
  assert.ok(shareableMusic(origin + '/file.mp3', origin))
  assert.ok(shareableMusic(url, origin))
})

test('all peers get the same MVP clip and a subsequent draw clears it', () => {
  const drivers = [{ id: 'a', name: 'A', team: 0 }, { id: 'b', name: 'B', team: 0 }, { id: 'c', name: 'C', team: 1 }]
  const match = new Match({ drivers, arena: 'meridian', rules: { ...DEFAULT_RULES, rounds: 2, lives: 1 } })
  const advance = n => { while (n-- > 0) match.step() }
  advance(PHYSICS.countdown * TICK_HZ)
  match.setVictory('a', { ...clip, start: 8 })
  match.setVictory('b', { ...clip, name: '夜航' })
  match.setVictory('c', { ...clip, start: 70 })
  for (const r of match.riders) if (r.id !== 'b') r.protectedUntil = 0
  match.step()
  assert.equal(match.winner, 0)
  match.setVictory('b', null)
  for (const peer of [false, true]) {
    const frame = unpackRosterFrame(packRosterFrame(match.snapshot(), peer), drivers)
    assert.equal(frame.mvp, 'b')
    assert.deepEqual(frame.victory, { ...clip, name: '夜航' })
  }
  advance((PHYSICS.roundBreak + PHYSICS.countdown) * TICK_HZ)
  for (const r of match.riders) r.protectedUntil = 0
  match.step()
  assert.equal(match.phase, 'break')
  assert.equal(match.winner, null)
  assert.equal(match.snapshot().mvp, undefined)
  assert.equal(match.snapshot().victory, undefined)
})

function ranged(t, bytes) {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (href, options) => {
    assert.equal(href, url)
    assert.equal(options.credentials, 'omit')
    const [first, end] = options.headers.Range.match(/\d+/g).map(Number)
    const last = Math.min(bytes.length - 1, end)
    requests.push([first, last])
    return new Response(bytes.subarray(first, last + 1), { status: 206,
      headers: { 'Content-Range': 'bytes ' + first + '-' + last + '/' + bytes.length } })
  })
  return requests
}

test('a long MP3 loads only the header and frames around the selected window', async t => {
  const file = readFileSync(new URL('../public/art/audio/horse-rap.mp3', import.meta.url))
  const requests = ranged(t, file)
  const signal = new AbortController().signal
  const layout = await inspectAudio(url, signal)
  assert.ok(layout.duration > 131)
  const media = await clipMedia({ url, start: 123.4 }, signal, layout)
  assert.equal(media.blob.type, 'audio/mpeg')
  assert.ok(media.offset > 0 && media.offset < .3)
  assert.equal(requests.length, 2)
  assert.equal(requests[0][0], 0)
  assert.ok(requests[1][0] > requests[0][1])
  assert.ok(requests.reduce((n, [a,b]) => n + b - a + 1, 0) < file.length / 20)
  const shorter = await clipMedia({ url, start: 123.4, seconds: 2.5 }, signal, layout)
  assert.equal(shorter.blob.type, 'audio/mpeg')
  assert.equal(requests[2][0], requests[1][0])
  assert.ok(shorter.blob.size < media.blob.size / 2)
})

test('PCM WAV ranges and headers match the requested number of sample frames', async t => {
  const bytes = Buffer.alloc(44 + 30 * 48000 * 4)
  bytes.write('RIFF')
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(2, 22)
  bytes.writeUInt32LE(48000, 24)
  bytes.writeUInt32LE(192000, 28)
  bytes.writeUInt16LE(4, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(bytes.length - 44, 40)
  const requests = ranged(t, bytes)
  const media = await clipMedia(clip, new AbortController().signal)
  const output = Buffer.from(await media.blob.arrayBuffer())
  assert.equal(output.readUInt32LE(40), 7.5 * 192000)
  assert.equal(output.readUInt32LE(4), output.length - 8)
  assert.equal(requests[1][0], 44 + 20.3 * 192000)
  assert.equal(requests[1][1] - requests[1][0] + 1, 7.5 * 192000)
  const short = await clipMedia({ ...clip, seconds: 2.3 }, new AbortController().signal)
  assert.equal(short.blob.size, 44 + 110400 * 4) // 2.3 s at 48 kHz, stereo 16-bit
})

test('a server ignoring Range is cancelled and falls back to native media seeking', async t => {
  let cancelled = false
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({ cancel() { cancelled = true } })))
  const media = await clipMedia(clip, new AbortController().signal)
  assert.equal(cancelled, true)
  assert.deepEqual(media, { url: url + '#t=20.3,27.8', offset: 20.3 })
  const short = await clipMedia({ ...clip, seconds: .1 }, new AbortController().signal)
  assert.equal(short.url, url + '#t=20.3,20.4')
})
