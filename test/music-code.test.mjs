import test from 'node:test'
import assert from 'node:assert/strict'
import { hasMusic, MUSIC_CODE_LIMIT, musicCode, musicShareLink, readMusicCode } from '../src/client/musicCode.ts'
import { MAX_BACKGROUND, MAX_VICTORY } from '../src/shared/soundtrack.ts'

const origin = 'https://play.example.org'
const song = { url: 'https://audio.example.org/race.mp3?id=8&v=2', name: '夜航 🎧 / A+B', duration: 150.5 }
const clip = { ...song, start: 10.2, seconds: 3.4 }
const pack = data => 'DL1-' + Buffer.from(JSON.stringify(data)).toString('base64url')

test('codes and game links round-trip only the chosen songs and clip ranges', () => {
  const playlist = { background: [song], victory: [clip, { ...song, start: 143 }] }
  const original = { ...playlist, background: [{ ...song, extra: 'private' }], server: 'private', volume: .8 }
  const code = musicCode(original, origin)
  assert.match(code, /^DL1-[A-Za-z0-9_-]+$/)
  assert.doesNotMatch(Buffer.from(code.slice(4), 'base64url').toString(), /private|volume/)
  const link = musicShareLink(code, new URL(origin + '/deadline/index.html?peer=ABCDEF&server=x#old'))
  assert.equal(link, origin + '/deadline/#music=' + code)
  assert.deepEqual(readMusicCode('  ' + link + '\n', origin), playlist)
  assert.deepEqual(readMusicCode(code, origin), playlist)
})

test('song and clip identity allow multiple different cuts of a single URL', () => {
  const list = { background: [song], victory: [clip, { ...song, start: 12 }] }
  assert.ok(hasMusic(list, { ...song, name: 'Other name' }))
  assert.ok(hasMusic(list, { ...song, start: 12, seconds: 7.5 }))
  assert.equal(hasMusic(list, { ...clip, start: 10 }), false)
  assert.equal(hasMusic(list, { ...clip, seconds: .1 }), false)
  assert.equal(hasMusic({ ...list, background: [] }, song), false)
  assert.deepEqual(readMusicCode(pack({
    background: [song, song], victory: [...list.victory, { ...clip, name: 'Duplicate' }],
  }), origin), list)
})

test('both lists can be full and same-site audio remains usable on a development server', () => {
  const local = 'http://127.0.0.1:4358'
  const background = Array.from({ length: MAX_BACKGROUND }, (_, i) => ({ ...song, url: local + '/' + i + '.mp3' }))
  const victory = Array.from({ length: MAX_VICTORY }, (_, i) => ({ ...clip, start: i, seconds: .1 }))
  const code = musicCode({ background, victory }, local)
  assert.deepEqual(readMusicCode(code, local), { background, victory })
  assert.equal(readMusicCode(code, origin), undefined)
  assert.equal(readMusicCode(pack({ background: [...background, song], victory }), local), undefined)
  assert.equal(readMusicCode(pack({ background, victory: [...victory, clip] }), local), undefined)
})

test('rejects broken codes, unsupported versions, insecure sources and invalid ranges without a partial result', () => {
  const bad = ['', 'xxx', 'DL1-%', 'DL1-AAA', 'DL2-e30', 'DL1-__8', 'x'.repeat(MUSIC_CODE_LIMIT + 1),
    origin + '/?music=' + pack({ background: [song], victory: [] }), pack(null), pack({}),
    pack({ background: [], victory: [] }), pack({ background: [song], victory: clip })]
  for (const input of bad) assert.equal(readMusicCode(input, origin), undefined)
  for (const url of ['data:audio/wav,123', 'javascript:void(0)', 'http://music.example.com/a.mp3',
    'https://localhost/a.mp3', 'https://192.168.0.1/play', 'https://user:pw@audio.example.org/file.mp3']) {
    const list = { background: [{ ...song, url }], victory: [clip] }
    assert.equal(musicCode(list, origin), undefined)
    assert.equal(readMusicCode(pack(list), origin), undefined)
  }
  for (const change of [{ duration: 0 }, { start: 150 }, { start: -1 }, { seconds: 0 }, { seconds: 7.6 }]) {
    assert.equal(readMusicCode(pack({ background: [song], victory: [{ ...clip, ...change }] }), origin), undefined)
  }
})
