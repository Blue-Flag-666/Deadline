import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_RULES } from '../src/config/defaults.ts'
import { startCountdown, suddenDeathCountdown } from '../src/client/cues.ts'

test('the starting grid only shows the last three seconds', () => {
  const countdown = phaseLeft => startCountdown({ phase: 'countdown', phaseLeft })
  assert.deepEqual([4, 3.01, 3, 2.1, 2, .01, 0].map(countdown), [0, 0, 3, 3, 2, 1, 0])
  assert.equal(startCountdown({ phase: 'playing', phaseLeft: 1 }), 0)
})

test('sudden death counts down the last five seconds even with fractional shrink times', () => {
  const rules = { ...DEFAULT_RULES, shrinkStart: 4.1, shrinkDuration: 3.2 }
  const countdown = time => suddenDeathCountdown({ phase: 'playing', time }, rules)
  assert.deepEqual([2.29, 2.3, 3.3, 4.3, 5.3, 6.3, 7.3].map(countdown), [0, 5, 4, 3, 2, 1, 0])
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
