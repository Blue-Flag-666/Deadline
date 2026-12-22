import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { Music } from '../src/client/music.ts'

function setup(t) {
  const streams = {}, loops = [], timers = []
  let poll
  const node = () => ({
    connect(output) { this.output = output; return output },
    gain: {
      events: [], value: 1,
      cancelScheduledValues(time) { this.events = this.events.filter(e => e[2] < time) },
      setValueAtTime(value, time) { this.events.push(['set', value, time]) },
      linearRampToValueAtTime(value, time) { this.events.push(['ramp', value, time]) },
      setTargetAtTime() {},
    },
  })
  const context = {
    currentTime: 0, state: 'running', createGain: node,
    createMediaElementSource(audio) {
      const stream = { ...node(), audio }
      streams[new URL(audio.src).pathname.split('/').pop()] = stream
      return stream
    },
    decodeAudioData: async () => ({ duration: 58 }),
    createBufferSource: () => ({
      ...node(),
      playbackRate: { value: 1 },
      start(time, offset, duration) { this.time = time; this.offset = offset; this.duration = duration; loops.push(this) },
      stop(time) { this.stopped = time },
    }),
  }
  globalThis.window = {
    Audio: class {
      paused = true
      readyState = 4
      async play() { this.paused = false }
      pause() { this.paused = true }
    },
    setTimeout: (callback, ms) => timers.push({ callback, ms }),
    setInterval(callback) { poll = callback; return 1 },
    clearInterval() { poll = undefined },
  }
  t.after(() => { delete globalThis.window })
  t.mock.method(globalThis, 'fetch', async () => new Response('loop'))
  const music = node()
  const player = new Music(context, new URL('https://example.test/'), music)
  return { context, player, streams, loops, music, timers, poll: () => poll?.() }
}

test('optional fills follow the track clock, pick chord-matched phrases and can leave space', async t => {
  const { player, streams, context, loops, poll } = setup(t)
  const random = t.mock.method(Math, 'random', () => .25)
  player.sync('lobby', true)
  await setImmediate()
  const lobby = streams['strings.mp3']
  context.currentTime = 9
  lobby.audio.currentTime = 14 * 60 / 130 - .2
  poll()
  poll()
  assert.equal(loops.length, 1)
  assert.equal(loops[0].time, 9.2)
  assert.equal(loops[0].offset, 1.025)
  assert.equal(loops[0].output, lobby.output)
  player.sync('playing', true)
  const race = streams['horse-rap.mp3']
  for (const beat of [14, 30, 46]) {
    context.currentTime = 10 + beat * 60 / 131
    race.audio.currentTime = beat * 60 / 131 - .25
    if (beat === 46) random.mock.mockImplementation(() => .9)
    poll()
    poll()
  }
  assert.equal(random.mock.callCount(), 4)
  assert.deepEqual(loops.slice(1).map(s => s.offset), [4.025, 7.025])
  assert.ok(loops.slice(1).every(s => s.output === race.output && s.duration < 1 && s.playbackRate.value === 1))
})

test('fills avoid the countdown, follow the sudden downbeat and stop on pause or death', async t => {
  const { player, streams, context, loops, poll } = setup(t)
  t.mock.method(Math, 'random', () => .45)
  player.sync('playing', true)
  player.scheduleSudden(10)
  await setImmediate()
  context.currentTime = streams['horse-rap.mp3'].audio.currentTime = 14 * 60 / 131 - .2
  poll()
  assert.equal(loops.length, 1)
  context.currentTime = 10
  player.sync('sudden', true)
  context.currentTime = 10 + 6 * 60 / 140 - .2
  poll()
  assert.equal(loops[1].time, 10 + 6 * 60 / 140)
  assert.equal(loops[0].playbackRate.value, 1)
  assert.equal(loops[1].playbackRate.value, 140 / 131)
  assert.equal(loops[1].offset, 11.025)
  assert.equal(loops[1].output, loops[0].output)
  player.sync('sudden', true, true)
  assert.ok(loops[1].stopped < loops[1].time)
  context.currentTime += 16 * 60 / 140
  poll()
  assert.equal(loops.length, 2)
  player.sync('sudden', true, false)
  poll()
  assert.ok(Math.abs(loops[2].time - (10 + 22 * 60 / 140)) < 1e-6)
  player.sync('sudden', false)
  assert.ok(loops[2].stopped < loops[2].time)
})

test('lobby and GO fade from actual playback even if the browser delayed the start', t => {
  const { context, player, streams } = setup(t)
  for (const [scene, file, duration] of [['lobby', 'strings.mp3', 2], ['playing', 'horse-rap.mp3', 1.5]]) {
    player.sync(scene, true)
    const { audio, output } = streams[file]
    context.currentTime += 3
    audio.onplaying()
    const now = context.currentTime
    assert.deepEqual(output.gain.events.slice(-2), [['set', 0, now], ['ramp', 1, now + duration]])
    player.sync(scene, true)
    assert.equal(audio.onplaying, null)
  }
})

test('the countdown stays at full level and hands off at zero with equal power', async t => {
  const { player, streams, loops, context, music, timers } = setup(t)
  player.sync('playing', true)
  const { audio, output } = streams['horse-rap.mp3']
  audio.onplaying()
  player.scheduleSudden(9.25)
  await setImmediate()
  const race = output.output
  assert.deepEqual(race.gain.events.filter(e => e[2] < 9.25), [['set', 1, 0]])
  assert.equal(loops[0].time, 9.25)
  assert.equal(loops[0].offset, .5)
  const outgoing = race.gain.events.filter(e => e[2] >= 9.25)
  const incoming = loops[0].output.gain.events
  assert.deepEqual(outgoing[0], ['set', 1, 9.25])
  assert.deepEqual(incoming[0], ['set', 0, 9.25])
  assert.deepEqual(outgoing.at(-1), ['ramp', 0, 9.43])
  assert.deepEqual(incoming.at(-1), ['ramp', 1, 9.43])
  assert.equal(outgoing.length, incoming.length)
  for (let i = 1; i < incoming.length; i++) {
    assert.equal(outgoing[i][2], incoming[i][2])
    const a = (outgoing[i - 1][1] + outgoing[i][1]) / 2
    const b = (incoming[i - 1][1] + incoming[i][1]) / 2
    assert.ok(Math.abs(a * a + b * b - 1) < .003)
  }
  assert.equal(loops[0].output.output, race.output)
  assert.equal(race.output.output, music)
  context.currentTime = 9.25
  player.sync('sudden', true)
  await setImmediate()
  assert.equal(audio.paused, false)
  assert.deepEqual(output.gain.events.at(-1), ['ramp', 1, 1.5])
  context.currentTime = 9.5
  timers.at(-1).callback()
  assert.equal(audio.paused, true)
  player.sync('sudden', true)
  assert.equal(audio.paused, true)
  assert.equal(loops.length, 1)
  assert.equal(loops[0].stopped, undefined)
})

test('slow decoding keeps the race stream audible until the loop can take over', async t => {
  const { player, streams, loops, context } = setup(t)
  const decoding = Promise.withResolvers()
  context.decodeAudioData = () => decoding.promise
  player.sync('playing', true)
  const { audio, output } = streams['horse-rap.mp3']
  audio.onplaying()
  player.scheduleSudden(5)
  context.currentTime = 5
  player.sync('sudden', true)
  await setImmediate()
  assert.equal(audio.paused, false)
  assert.deepEqual(output.output.gain.events, [['set', 1, 0]])
  assert.equal(loops.length, 0)
  context.currentTime = 5.75
  decoding.resolve({ duration: 58 })
  await setImmediate()
  assert.equal(loops[0].time, 5.75)
  assert.equal(loops[0].offset, 1.25)
  assert.deepEqual(loops[0].output.gain.events[0], ['set', 0, 5.75])
  assert.deepEqual(output.output.gain.events.at(-1), ['ramp', 0, 5.93])
})

test('pause cancels queued music, resumes the countdown in phase and preserves loop position', async t => {
  const { player, streams, loops, context } = setup(t)
  player.sync('playing', true)
  player.scheduleSudden(5)
  await setImmediate()
  context.currentTime = 3
  player.sync('playing', false)
  assert.equal(loops[0].stopped, 3)
  context.currentTime = 8
  player.sync('playing', true)
  player.scheduleSudden(10)
  await setImmediate()
  const events = streams['horse-rap.mp3'].output.output.gain.events
  assert.ok(events.filter(e => e[2] <= 10).every(e => e[1] === 1))
  assert.deepEqual(events.at(-1), ['ramp', 0, 10.18])
  assert.equal(loops[1].time, 10)
  context.currentTime = 10
  player.sync('sudden', true)
  context.currentTime = 12
  player.sync('sudden', false)
  context.currentTime = 18
  player.sync('sudden', true)
  await setImmediate()
  assert.equal(loops[2].offset, 2.5)
})

test('a loop that finishes loading after the round ends stays silent', async t => {
  const { player, loops } = setup(t)
  player.sync('playing', true)
  player.scheduleSudden(8)
  player.sync('break', true)
  await setImmediate()
  assert.equal(loops.length, 0)
})

test('respawn restores the current mix once, without resetting either track or changing the music slider', async t => {
  const { player, context, streams, music, loops } = setup(t)
  player.sync('playing', true)
  player.scheduleSudden(9)
  await setImmediate()
  const { audio, output } = streams['horse-rap.mp3']
  const race = output.output
  const level = race.output.gain
  context.currentTime = 3
  player.sync('playing', true, true)
  assert.deepEqual(level.events.at(-1), ['ramp', 0, 3.025])
  context.currentTime = audio.currentTime = 8
  level.value = 0
  player.sync('playing', true, false)
  assert.equal(audio.currentTime, 8)
  assert.deepEqual(level.events.slice(-2), [['set', 0, 8], ['ramp', 1, 9.5]])
  assert.deepEqual(race.gain.events.at(-1), ['ramp', 0, 9.18])
  context.currentTime = 9
  player.sync('sudden', true, false)
  assert.deepEqual(level.events.at(-1), ['ramp', 1, 9.5])
  assert.equal(loops.length, 1)
  assert.equal(loops[0].time, 9)
  assert.deepEqual(music.gain.events, [])
})

test('a custom playlist still schedules Redline and its respawn fade without starting the default songs', async t => {
  const { player, context, streams, loops } = setup(t)
  player.sync('playing', true, false, true)
  player.scheduleSudden(5)
  await setImmediate()
  context.currentTime = 5
  player.sync('sudden', true, true, true)
  assert.deepEqual(Object.keys(streams), [])
  assert.equal(loops.length, 1)
  assert.equal(loops[0].time, 5)
  context.currentTime = 10
  player.sync('sudden', true, false, true)
  assert.deepEqual(loops[0].output.output.gain.events.at(-1), ['ramp', 1, 11.5])
  player.sync('break', true, false, true)
  assert.equal(loops[0].stopped, 11.5)
})

test('a regular finish fades from the current mix and cancels pending sudden death', async t => {
  const { player, context, streams, timers, loops } = setup(t)
  player.sync('playing', true)
  player.scheduleSudden(8)
  await setImmediate()
  const { audio, output } = streams['horse-rap.mp3']
  const race = output.output
  context.currentTime = 6
  player.sync('break', true)
  assert.equal(loops[0].stopped, 6)
  assert.deepEqual(race.gain.events.at(-1), ['set', 1, 6])
  assert.deepEqual(output.gain.events.at(-1), ['ramp', 0, 7.5])
  assert.ok(timers.at(-1).ms >= 1500 && !audio.paused)
  timers.at(-1).callback()
  assert.ok(audio.paused)
})

test('sudden death ending during a respawn fades from the current level without a swell', async t => {
  const { player, context, loops } = setup(t)
  player.sync('playing', true, true)
  player.scheduleSudden(5)
  await setImmediate()
  context.currentTime = 5
  player.sync('sudden', true, false)
  const loop = loops[0]
  const level = loop.output.output.gain
  assert.deepEqual(level.events.at(-1), ['ramp', 1, 6.5])
  context.currentTime = 5.75
  level.value = .5
  player.sync('break', true)
  assert.deepEqual(level.events.at(-1), ['set', .5, 5.75])
  assert.deepEqual(loop.output.gain.events.at(-1), ['ramp', 0, 7.25])
  assert.equal(loop.stopped, 7.25)
})

test('dying again cancels the respawn ramp and stays silent through the break', t => {
  const { player, context, streams } = setup(t)
  player.sync('playing', true, true)
  const level = streams['horse-rap.mp3'].output.output.output.gain
  context.currentTime = 5
  player.sync('playing', true, false)
  context.currentTime = 5.5
  player.sync('break', true, true)
  player.sync('break', true, true)
  assert.deepEqual(level.events.at(-1), ['ramp', 0, 5.525])
  assert.ok(!level.events.some(e => e[2] > 5.525))
  context.currentTime = 9.5
  player.sync('countdown', true, false)
  assert.deepEqual(level.events.at(-1), ['set', 1, 9.5])
})
