import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_RULES, TICK_HZ } from '../src/config/defaults.ts'
import { createCue, suddenDeathCountdown } from '../src/client/cues.ts'

test('sudden death counts down only the final five simulation seconds, including fractional room settings', () => {
  const rules = { ...DEFAULT_RULES, shrinkStart: 4.1, shrinkDuration: 3.2 }
  const frame = { phase: 'playing', time: 0 }
  const changes = []
  let previous = 0
  for (let tick = 0; tick <= 8 * TICK_HZ; tick++) {
    frame.time = tick / TICK_HZ
    const seconds = suddenDeathCountdown(frame, rules)
    if (seconds !== previous) changes.push([frame.time, seconds])
    previous = seconds
  }
  assert.deepEqual(changes, [[2.3, 5], [3.3, 4], [4.3, 3], [5.3, 2], [6.3, 1], [7.3, 0]])
})

test('a short round only displays the time available and other phases stay silent', () => {
  const rules = { ...DEFAULT_RULES, shrinkStart: 2, shrinkDuration: .5 }
  const frame = { phase: 'playing', time: 0 }
  assert.equal(suddenDeathCountdown(frame, rules), 3)
  assert.equal(suddenDeathCountdown(frame, { ...rules, shrinking: false }), 0)
  assert.equal(suddenDeathCountdown({ ...frame, suddenDeath: true }, rules), 0)
  for (const phase of ['countdown', 'break', 'finished']) {
    assert.equal(suddenDeathCountdown({ ...frame, phase }, rules), 0)
  }
})

test('timer beep is short, audible and has no hard edges', () => {
  for (const sampleRate of [44100, 48000]) {
    const samples = createCue({
      sampleRate,
      createBuffer: (_, size) => {
        const data = new Float32Array(size)
        return { getChannelData: () => data }
      },
    }, 'suddenTick').getChannelData(0)
    assert.ok(samples.length / sampleRate < .2)
    assert.equal(samples[0], 0)
    assert.ok(Math.abs(samples.at(-1)) < .0001)
    assert.ok(Math.max(...samples) > .1 && Math.max(...samples.map(Math.abs)) < .2)
  }
})
