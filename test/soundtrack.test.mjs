import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { readFileSync } from 'node:fs'
import { clipEnvelope, clipMedia } from '../src/client/linkAudio.ts'
import { inspectAudio } from '../src/client/audioRange.ts'
import { startCountdown } from '../src/client/cues.ts'
import { OnlineMusic } from '../src/client/onlineMusic.ts'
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
  assert.equal(readSong(named).name, '夜航')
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

test('the match draws one winner slot once and only sends that clip in snapshots', t => {
  const drivers = [{ id: 'a', name: 'A', team: 0 }, { id: 'b', name: 'B', team: 1 }]
  const match = new Match({ drivers, arena: 'meridian', rules: { ...DEFAULT_RULES, lives: 1 } })
  const list = Array.from({ length: 5 }, (_, i) => ({ url, start: i * 10, seconds: i + 1 }))
  match.setVictory('a', list)
  for (let tick = 0; tick < TICK_HZ * 4; tick++) match.step()
  match.riders[1].lives = 0
  match.riders[1].alive = false
  const random = t.mock.method(Math, 'random', () => .87)
  match.step()
  assert.equal(match.winner, 0)
  const count = random.mock.callCount()
  match.setVictory('a', [])
  for (const peer of [true, false]) {
    const frame = unpackRosterFrame(packRosterFrame(match.snapshot(), peer), drivers)
    assert.deepEqual(frame.victory, list[4])
  }
  assert.equal(random.mock.callCount(), count)
})

test('direct links are canonicalized, old catalogue entries and invalid URLs are ignored', () => {
  const value = { ...song, cookie: 'sensitive', url: '  ' + url + '#t=2,5' }
  assert.deepEqual(victoryClip(value), clip)
  assert.deepEqual(readSong(value), { url, duration: 170 })
  for (const start of [NaN, -1, Infinity, 86400, '2', null]) assert.equal(victoryClip({ ...clip, start }), undefined)
  for (const url of ['relative.mp3', 'data:audio/mpeg,1', 'file:///test.mp3', 'https://user:pass@site.com/test.mp3', 'https://', 123]) {
    assert.equal(musicUrl(url), undefined)
    assert.equal(victoryClip({ ...clip, url }), undefined)
  }
  assert.equal(readSong({ songId: 149297, duration: 137 }), undefined)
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

test('both grids hold for one second before 3 and every peer receives the same frozen winning clip', () => {
  const drivers = [{ id: 'a', name: 'A', team: 0 }, { id: 'b', name: 'B', team: 0 }, { id: 'c', name: 'C', team: 1 }]
  const match = new Match({ drivers, arena: 'meridian', rules: { ...DEFAULT_RULES, rounds: 2, lives: 1 } })
  const advance = n => { while (n-- > 0) match.step() }
  const checkGrid = () => {
    assert.equal(match.snapshot().phaseLeft, 4)
    assert.equal(match.snapshot().victory, undefined)
    assert.equal(startCountdown(match.snapshot()), 0)
    advance(TICK_HZ - 1)
    assert.equal(startCountdown(match.snapshot()), 0)
    advance(1)
    for (const digit of [3, 2, 1]) {
      assert.equal(startCountdown(match.snapshot()), digit)
      advance(TICK_HZ)
    }
    assert.equal(match.phase, 'playing')
    assert.equal(startCountdown(match.snapshot()), 0)
  }
  checkGrid()
  match.setVictory('a', { ...clip, start: 8 })
  match.setVictory('b', { ...clip, name: '夜航' })
  match.setVictory('c', { ...clip, start: 70 })
  for (const r of match.riders) if (r.id !== 'b') r.protectedUntil = 0
  match.step()
  assert.equal(match.winner, 0)
  assert.equal(match.snapshot().phaseLeft, 7.5)
  match.setVictory('b', null)
  for (const peer of [false, true]) {
    const frame = unpackRosterFrame(packRosterFrame(match.snapshot(), peer), drivers)
    assert.equal(frame.mvp, 'b')
    assert.deepEqual(frame.victory, { ...clip, name: '夜航' })
  }
  advance(PHYSICS.roundBreak * TICK_HZ)
  checkGrid()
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
  assert.ok(layout.duration > 210)
  const media = await clipMedia({ url, start: 123.4 }, signal, layout)
  assert.equal(media.blob.type, 'audio/mpeg')
  assert.ok(media.offset > 0 && media.offset < .3)
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[0], [0, 8191])
  assert.ok(requests[1][0] > 2_000_000)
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

function player(t) {
  const streams = []
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const ctx = {
    currentTime: 0,
    createMediaElementSource(audio) {
      return { connect(gain) { streams.push({ audio, gain: gain.gain }); return gain } }
    },
    createGain() {
      return {
        connect() {}, disconnect() {},
        gain: {
          value: 1, events: [], cancelScheduledValues() {},
          setValueAtTime(v, at) { this.events.push(['set', v, at]) },
          linearRampToValueAtTime(v, at) { this.events.push(['ramp', v, at]) },
        },
      }
    },
  }
  globalThis.window = {
    setTimeout: globalThis.setTimeout,
    Audio: class {
      paused = true
      readyState = 4
      currentTime = 0
      duration = 170
      async play() { this.paused = false }
      pause() { this.paused = true }
      load() {}
      removeAttribute() { this.src = '' }
    },
  }
  t.after(() => { delete globalThis.window })
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 200 }))
  const music = new OnlineMusic(ctx, {}, () => {}, () => 1)
  const tick = ms => { ctx.currentTime += ms / 1000; t.mock.timers.tick(ms) }
  return { music, streams, tick }
}
const result = { phase: 'break', victory: clip, round: 1, phaseLeft: 7.5 }

test('restarting the winning round stops the old clip, while a normal next round keeps its tail', async t => {
  const { music, streams, tick } = player(t)
  music.sync('break', true, false, url, result)
  await setImmediate()
  tick(7500)
  const [bg, win] = streams
  assert.equal(win.audio.paused, false)
  music.sync('countdown', true, false, url, { phase: 'countdown', round: 2 })
  assert.equal(win.audio.paused, false)
  tick(1000)
  music.sync('break', true, false, url, { ...result, round: 2 })
  await setImmediate()
  tick(2000)
  assert.equal(streams[2].audio.paused, false)
  music.sync('countdown', true, false, url, { phase: 'countdown', round: 2 })
  assert.equal(streams[2].audio.paused, true)
  assert.equal(bg.audio.paused, false)
})

test('a short win stops on its own clock and a late listener does not restart it', async t => {
  const { music, streams, tick } = player(t)
  const frame = { ...result, victory: { ...clip, seconds: 2 } }
  music.sync('playing', true, false, url)
  music.sync('break', true, false, url, frame)
  await setImmediate()
  tick(1000)
  assert.equal(streams[1].audio.paused, false)
  assert.deepEqual(streams[1].gain.events.at(-1), ['ramp', 0, 3])
  tick(1999)
  assert.equal(streams[1].audio.paused, false)
  tick(1)
  assert.equal(streams[1].audio.paused, true)
  assert.equal(streams[0].audio.paused, false)
  music.sync('break', true, false, url, { ...frame, phaseLeft: 4 })
  await setImmediate()
  assert.equal(streams.length, 2)
})

test('very short clips start at full level and only fade over the last half', t => {
  const { music, streams } = player(t)
  music.sync('playing', true, false, url)
  const level = streams[0].gain
  clipEnvelope(level, 0, .4, .4)
  assert.deepEqual(level.events, [['set', 1, 0], ['set', 1, .2], ['ramp', 0, .4]])
})

test('background playlist advances and wraps, preserves playback over edits, and skips failed tracks', t => {
  const { music, streams } = player(t)
  const list = [url, url + 'b', url + 'c']
  music.sync('lobby', true, false, list)
  streams[0].audio.onended()
  streams[1].audio.currentTime = 24
  music.sync('lobby', true, false, [list[1], list[0], list[2]])
  assert.equal(streams.length, 2)
  assert.equal(streams[1].audio.currentTime, 24)
  streams[1].audio.onended()
  assert.equal(streams[2].audio.src, list[0])
  streams[2].audio.onerror()
  assert.equal(streams[3].audio.src, list[2])
  streams[3].audio.onended()
  assert.equal(streams[4].audio.src, list[1])
  streams[4].audio.onerror()
  assert.equal(streams[5].audio.src, list[2])
  streams[5].audio.onerror()
  assert.equal(music.custom, false)
})

test('custom music fades from actual respawn playback and stays paused throughout sudden death and its break', t => {
  const { music, streams, tick } = player(t)
  const sync = (scene, dead = false) => music.sync(scene, true, dead, [url])
  sync('playing')
  const { audio, gain } = streams[0]
  audio.onplaying()
  audio.currentTime = 28
  sync('playing', true)
  assert.equal(audio.paused, true)
  assert.deepEqual(gain.events.at(-1), ['set', 0, 0])
  tick(5000)
  sync('playing')
  tick(500)
  audio.onplaying()
  assert.deepEqual(gain.events.slice(-2), [['set', 0, 5.5], ['ramp', 1, 7]])
  for (const phase of ['sudden', 'break']) {
    sync(phase)
    music.resume()
    assert.equal(audio.paused, true)
  }
  sync('countdown')
  assert.equal(audio.paused, false)
  assert.equal(audio.currentTime, 28)
})

test('custom loop pauses on death, resumes in place and overlaps the direct victory start by half a second', async t => {
  const { music, streams, tick } = player(t)
  const sync = (scene, dead = false) => music.sync(scene, true, dead, clip.url, result)
  sync('lobby')
  await setImmediate()
  const [bg] = streams
  assert.equal(streams.length, 1)
  assert.equal(bg.audio.paused, false)
  bg.audio.currentTime = 12
  sync('countdown')
  sync('playing', true)
  assert.equal(bg.audio.paused, true)
  sync('playing')
  assert.equal(bg.audio.currentTime, 12)
  assert.equal(bg.audio.paused, false)
  sync('break')
  await setImmediate()
  const win = streams[1]
  win.audio.onloadedmetadata()
  assert.deepEqual(bg.gain.events.at(-1), ['ramp', 0, 1.5])
  tick(1000)
  assert.equal(win.audio.currentTime, clip.start)
  assert.equal(win.audio.paused, false)
  assert.equal(bg.audio.paused, false)
  assert.deepEqual(win.gain.events, [['set', 1, 1], ['set', 1, 7.65], ['ramp', 0, 8.5]])
  tick(500)
  assert.equal(bg.audio.paused, true)
  tick(6000)
  sync('countdown')
  assert.equal(win.audio.paused, false)
  tick(1000)
  assert.equal(win.audio.paused, true)
  assert.equal(bg.audio.paused, false)
  assert.equal(bg.audio.currentTime, 12)
})

test('eliminated listeners join the clip in phase and hear the last second on the result screen', async t => {
  const { music, streams, tick } = player(t)
  music.sync('break', true, true, undefined, { ...result, phaseLeft: 3.5 })
  await setImmediate()
  const win = streams[0]
  assert.equal(win.audio.paused, false)
  assert.equal(win.audio.currentTime, clip.start + 3)
  tick(3500)
  music.sync('finished', true, false)
  assert.equal(win.audio.paused, false)
  tick(1000)
  assert.equal(win.audio.paused, true)
})
