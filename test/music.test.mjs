import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { Music } from '../src/client/music.ts'
import { OnlineMusic } from '../src/client/onlineMusic.ts'

const url = 'https://music.example.org/track.mp3?v=2'
const clip = { url, start: 20.3 }
const result = { phase: 'break', victory: clip, round: 1, phaseLeft: 7.5 }

// Use the same clock and media elements for the bundled tracks and custom playlist.
function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 200 }))
  const streams = [], loops = []
  const node = () => ({
    connect(output) { return output },
    disconnect() {},
    gain: {
      value: 1, cancelScheduledValues() {}, setTargetAtTime() {},
      setValueAtTime() {}, linearRampToValueAtTime() {},
    },
  })
  const context = {
    currentTime: 0, state: 'running', createGain: node,
    createMediaElementSource(audio) { streams.push(audio); return node() },
    decodeAudioData: async () => ({ duration: 58 }),
    createBufferSource: () => ({
      ...node(), playbackRate: { value: 1 },
      start(time, offset) { this.time = time; this.offset = offset; loops.push(this) },
      stop(time) { this.stopped = time },
    }),
  }
  globalThis.window = {
    setInterval() {}, clearInterval() {},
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
  const tick = ms => { context.currentTime += ms / 1000; t.mock.timers.tick(ms) }
  return { context, streams, loops, tick }
}

function bundled(t) {
  const audio = setup(t)
  return { ...audio, player: new Music(audio.context, new URL('https://example.test/'), {}) }
}

function playlist(t) {
  const audio = setup(t)
  return { ...audio, music: new OnlineMusic(audio.context, {}, () => {}, () => 1) }
}

test('a slow decode keeps the race stream playing until sudden death is ready', async t => {
  const { player, streams, loops, context, tick } = bundled(t)
  const decoding = Promise.withResolvers()
  context.decodeAudioData = () => decoding.promise
  player.sync('playing', true)
  player.scheduleSudden(5)
  tick(5000)
  player.sync('sudden', true)
  await setImmediate()
  assert.equal(streams[0].paused, false)
  assert.equal(loops.length, 0)
  decoding.resolve({ duration: 58 })
  await setImmediate()
  assert.equal(loops.length, 1)
  tick(1000)
  assert.equal(streams[0].paused, true)
})

test('pausing cancels scheduled playback and resumes sudden death at the saved position', async t => {
  const { player, loops, tick } = bundled(t)
  player.sync('playing', true)
  player.scheduleSudden(5)
  await setImmediate()
  tick(3000)
  player.sync('playing', false)
  assert.equal(loops[0].stopped, 3)
  tick(5000)
  player.sync('playing', true)
  player.scheduleSudden(10)
  await setImmediate()
  assert.equal(loops[1].time, 10)
  tick(2000)
  player.sync('sudden', true)
  tick(2000)
  player.sync('sudden', false)
  tick(6000)
  player.sync('sudden', true)
  await setImmediate()
  assert.equal(loops[2].offset, loops[1].offset + 2)
})

test('a loop that finishes loading after the round ends stays silent', async t => {
  const { player, loops } = bundled(t)
  player.sync('playing', true)
  player.scheduleSudden(8)
  player.sync('break', true)
  await setImmediate()
  assert.equal(loops.length, 0)
})

test('a custom playlist replaces the default race track but still plays sudden death', async t => {
  const { player, streams, loops } = bundled(t)
  player.sync('playing', true, false, true)
  player.scheduleSudden(5)
  await setImmediate()
  assert.equal(streams.length, 0)
  assert.deepEqual(loops.map(loop => loop.time), [5])
})

test('restarting the winning round stops the old clip, while a normal next round keeps its tail', async t => {
  const { music, streams, tick } = playlist(t)
  music.sync('break', true, false, url, result)
  await setImmediate()
  tick(7500)
  const [bg, win] = streams
  assert.equal(win.paused, false)
  music.sync('countdown', true, false, url, { phase: 'countdown', round: 2 })
  assert.equal(win.paused, false)
  tick(1000)
  music.sync('break', true, false, url, { ...result, round: 2 })
  await setImmediate()
  tick(2000)
  assert.equal(streams[2].paused, false)
  music.sync('countdown', true, false, url, { phase: 'countdown', round: 2 })
  assert.equal(streams[2].paused, true)
  assert.equal(bg.paused, false)
})

test('a short win stops on its own clock and a late listener does not restart it', async t => {
  const { music, streams, tick } = playlist(t)
  const frame = { ...result, victory: { ...clip, seconds: 2 } }
  music.sync('playing', true, false, url)
  music.sync('break', true, false, url, frame)
  await setImmediate()
  tick(1000)
  assert.equal(streams[1].paused, false)
  tick(2000)
  assert.equal(streams[1].paused, true)
  assert.equal(streams[0].paused, false)
  music.sync('break', true, false, url, { ...frame, phaseLeft: 4 })
  await setImmediate()
  assert.equal(streams.length, 2)
})

test('background playlist advances and wraps, preserves playback over edits, and skips failed tracks', t => {
  const { music, streams } = playlist(t)
  const list = [url, url + 'b', url + 'c']
  music.sync('lobby', true, false, list)
  streams[0].onended()
  streams[1].currentTime = 24
  music.sync('lobby', true, false, [list[1], list[0], list[2]])
  assert.equal(streams.length, 2)
  assert.equal(streams[1].currentTime, 24)
  streams[1].onended()
  assert.equal(streams[2].src, list[0])
  streams[2].onerror()
  assert.equal(streams[3].src, list[2])
  streams[3].onended()
  assert.equal(streams[4].src, list[1])
  streams[4].onerror()
  assert.equal(streams[5].src, list[2])
  streams[5].onerror()
  assert.equal(music.custom, false)
})

test('a custom track resumes after respawn and stays paused through sudden death', t => {
  const { music, streams } = playlist(t)
  const sync = (scene, dead = false) => music.sync(scene, true, dead, [url])
  sync('playing')
  const [audio] = streams
  audio.currentTime = 28
  sync('playing', true)
  assert.equal(audio.paused, true)
  sync('playing')
  assert.equal(audio.paused, false)
  for (const phase of ['sudden', 'break']) {
    sync(phase)
    music.resume()
    assert.equal(audio.paused, true)
  }
  sync('countdown')
  assert.equal(audio.paused, false)
  assert.equal(audio.currentTime, 28)
})

test('eliminated listeners join the clip in phase and hear the last second on the result screen', async t => {
  const { music, streams, tick } = playlist(t)
  music.sync('break', true, true, undefined, { ...result, phaseLeft: 3.5 })
  await setImmediate()
  const win = streams[0]
  assert.equal(win.paused, false)
  assert.equal(win.currentTime, clip.start + 3)
  tick(3500)
  music.sync('finished', true, false)
  assert.equal(win.paused, false)
  tick(1000)
  assert.equal(win.paused, true)
})
