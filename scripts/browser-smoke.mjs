import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { DEVICE_BENCHMARK_RULES } from '../src/config/defaults.ts'
import { musicCode, musicShareLink, readMusicCode } from '../src/client/musicCode.ts'

const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const entry = new URL(process.env.DEADLINE_STATIC_TEST_URL ?? 'https://sites.b-f.fun/deadline/')
if (!entry.pathname.endsWith('/')) entry.pathname += '/'
const entryUrl = entry.href
const browserRoom = process.env.DEADLINE_BROWSER_ROOM_TEST === '1'
const server = process.env.DEADLINE_GAME_SERVER
const profile = await mkdtemp(join(tmpdir(), 'deadline-chrome-'))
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
const debugPort = await reservePort()
const debug = 'http://127.0.0.1:' + debugPort
const hardware = process.env.DEADLINE_GPU === '1'
const duration = Number(process.env.DEADLINE_BENCHMARK_SECONDS ?? '0')
const benchmarkMobile = process.env.DEADLINE_BENCHMARK_IPAD_VIEWPORT === '1'
const browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=' + debugPort, '--user-data-dir=' + profile,
  '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-crash-reporter', '--disable-breakpad',
  ...(duration ? ['--window-size=1920,1177', '--force-device-scale-factor=1'] : ['--window-size=1280,800']),
  ...(hardware ? ['--enable-gpu', '--force-high-performance-gpu'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']),
  'about:blank'], { stdio: 'ignore', windowsHide: true })
let socket
let secondSocket
async function benchmark(send, evaluate) {
  const cap = Number(process.env.DEADLINE_BENCHMARK_FPS ?? '0')
  assert.ok(Number.isInteger(cap) && cap >= 0 && cap <= 1000, 'invalid benchmark FPS cap')
  const bloom = process.env.DEADLINE_BENCHMARK_BLOOM
  assert.ok(bloom === undefined || bloom === '0' || bloom === '1', 'invalid benchmark bloom setting')
  const path = await mkdtemp(join(process.env.DEADLINE_SCREENSHOTS ?? profile, 'run-'))
  await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: path })
  await evaluate(`document.querySelector('#settings').click(); const p=document.querySelector('[name=preset]');
    p.value=${JSON.stringify(benchmarkMobile ? 'auto' : 'high')}; p.dispatchEvent(new Event('input',{bubbles:true}));
    const bloom=${bloom === undefined ? 'null' : bloom === '1'};
    if (bloom!==null) {
      const field=document.querySelector('[name=bloom]');
      field.checked=bloom; field.dispatchEvent(new Event('input',{bubbles:true}));
    }
    const fps=document.querySelector('[name=fps-preset]'), cap=${cap};
    fps.value=[0,30,60,90,120,144].includes(cap) ? String(cap) : 'custom';
    fps.dispatchEvent(new Event('input',{bubbles:true}));
    if (fps.value==='custom') {
      const input=document.querySelector('[name=fps]');
      input.value=String(cap); input.dispatchEvent(new Event('input',{bubbles:true}));
    }
    document.querySelector('#close-panel').click();
    document.querySelector('#solo').click();
    document.querySelector('[name=bots]').value=7;
    const rules=${JSON.stringify({ ...DEVICE_BENCHMARK_RULES, shrinkStart: duration < 120 ? Math.max(30, Math.floor(duration * .68))
      : duration - (900 - DEVICE_BENCHMARK_RULES.shrinkStart) })};
    for (const [name,value] of Object.entries(rules)) {
      const field=document.querySelector('[name=rule-'+name+']');
      if (typeof value==='boolean') field.checked=value; else field.value=value;
    }
    document.querySelector('#match-form').requestSubmit(); true`)
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'w', code: 'KeyW', windowsVirtualKeyCode: 87 })
  await eventually(() => evaluate("!document.querySelector('#hud')?.hidden && Number(document.querySelector('#speed').textContent)>0"), 'benchmark start')
  const start = performance.now()
  let nextLog = 0
  const thermal = ['elapsed_s,gpu,temp_c,graphics_mhz,util_pct,power_w,sw_thermal_limit,hw_thermal_limit']
  const thermalFields = 'name,temperature.gpu,clocks.gr,utilization.gpu,power.draw'
  const thermalReasons = ',clocks_event_reasons.sw_thermal_slowdown,clocks_event_reasons.hw_thermal_slowdown'
  let queryThermalReasons = true
  while (performance.now() - start < duration * 1000) {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 })
    await new Promise(resolve => setTimeout(resolve, 550))
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 })
    await new Promise(resolve => setTimeout(resolve, 1360))
    const seconds = Math.floor((performance.now() - start) / 1000)
    if (seconds >= nextLog) {
      console.log('Benchmark', seconds + 's', await evaluate("document.querySelector('#stats')?.textContent"), await evaluate("document.querySelector('#round')?.textContent"))
      const sampleGpu = fields => spawnSync('nvidia-smi', ['--query-gpu=' + fields,
        '--format=csv,noheader,nounits'], { encoding: 'utf8', windowsHide: true, timeout: 3000 })
      let sample = sampleGpu(thermalFields + (queryThermalReasons ? thermalReasons : ''))
      if (queryThermalReasons && sample.status !== 0 && !sample.error) {
        queryThermalReasons = false
        sample = sampleGpu(thermalFields)
      }
      if (sample.status === 0) {
        for (const gpu of sample.stdout.trim().split(/\r?\n/)) thermal.push(seconds + ',' + gpu + (queryThermalReasons ? '' : ',,'))
      }
      nextLog += 60
    }
  }
  await evaluate("document.querySelector('#report').click(); true")
  if (thermal.length > 1) await writeFile(join(path, 'deadline-thermal.csv'), thermal.join('\n') + '\n')
  await eventually(async () => {
    const report = await readFile(join(path, 'deadline-performance.json'), 'utf8')
    const data = JSON.parse(report)
    if (data.durationSec < duration) return false
    assert.equal(data.graphics.fps, cap)
    assert.equal(data.entrants, 8)
    assert.equal(data.rules.trailTime, 600)
    assert.ok(data.frames > 0 && data.peakActiveTrailSegments > 0)
    if (duration >= 120) {
      assert.equal(data.observedRingStage, 2, 'benchmark must include both shrink stages')
      assert.ok(data.lastRoundPlayTimeSec >= duration * .95, 'the match must stay active during the benchmark')
    }
    console.log('Performance file:', join(path, 'deadline-performance.json'))
    console.log(report)
    return true
  }, 'benchmark report')
}
async function eventually(fn, label, timeout = 18000) {
  const expires = performance.now() + timeout
  let cause
  while (performance.now() < expires) {
    try { const value = await fn(); if (value) return value } catch (error) { cause = error }
    await new Promise(resolve => setTimeout(resolve, 180))
  }
  throw new Error('Timeout: ' + label, { cause })
}
async function checkMusicSharing(evaluate) {
  const song = { url: new URL('art/audio/horse-rap.mp3', entry).href, name: '夜航 & 竞速', duration: 210 }
  const win = { ...song, start: 23.4, seconds: 2.5 }
  const code = musicCode({ background: [song], victory: [{ ...win, start: 7 }, win] }, entry.origin)
  const link = musicShareLink(code, entry)
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click(); true`)
  const count = selector => evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`)
  await evaluate(`location.hash = ${JSON.stringify(new URL(link).hash)}; true`)
  await eventually(async () => await count('#music-share[open] [data-songs] input') === 3, 'music share opens in import mode')
  assert.equal(await count('[data-songs] :checked, .music-row'), 0, 'link does not preselect or save anything')
  assert.equal(await evaluate(`fetch(${JSON.stringify(song.url)}, { headers: { Range: 'bytes=1024-2047' } })
    .then(async r => r.status === 206 && (await r.arrayBuffer()).byteLength === 1024)`), true, 'offline audio is seekable')
  await click('[data-songs=victory] > :last-child input')
  await click('[data-add]')
  assert.equal(await count('[data-list=background] .music-row'), 0)
  assert.equal(await count('[data-list=victory] .music-row'), 1)
  assert.equal(await count('[data-songs] input:disabled'), 1, 'only the imported clip is a duplicate')
  await click('[data-export]')
  assert.equal(await evaluate(`(() => {
    const box = document.querySelector('[data-songs=victory] input')
    const rect = box.getBoundingClientRect()
    return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === box
  })()`), true, 'the song checkbox is visible and clickable')
  await click('[data-songs=victory] button')
  const exported = await evaluate("document.querySelector('#music-code').value")
  assert.deepEqual(readMusicCode(exported, entry.origin), { background: [], victory: [win] })
  await click('[data-dismiss]')
  const musicFlags = () => evaluate(`(() => {
    const p = JSON.parse(localStorage.getItem('deadline/preferences/v1'))
    return [p.backgroundEnabled, p.victoryEnabled, p.background.length, p.victory.length]
  })()`)
  assert.equal(await count('.music-slots [role=switch]:checked'), 2, 'both music lists start enabled')
  await click('[name=victoryEnabled]')
  assert.deepEqual(await musicFlags(), [true, false, 0, 1])
  await click('[name=backgroundEnabled]')
  await click('[data-share-music]')
  await click('[data-import]')
  await evaluate(`(() => {
    const input = document.querySelector('#music-code')
    input.value = ${JSON.stringify(code)}
    input.dispatchEvent(new Event('input'))
  })()`)
  await click('[data-songs=background] input')
  await click('[data-add]')
  await click('[data-dismiss]')
  assert.deepEqual(await musicFlags(), [false, false, 1, 1], 'import leaves disabled lists off')
  await click('[data-tab=input]')
  await click('[data-tab=music]')
  assert.equal(await count('.music-slots [role=switch]:checked'), 0)
  await click('[name=victoryEnabled]')
  assert.deepEqual(await musicFlags(), [false, true, 1, 1], 'switches preserve both lists independently')
  await click('[name=backgroundEnabled]')
  await click('[data-list=background] [data-remove]')
  await click('[data-list=victory] [data-remove]')
  await click('#close-panel')
}

async function assertVisibleScene(send, evaluate) {
  await evaluate("document.querySelector('#world').style.zIndex = '1000'; true")
  try {
    await eventually(async () => {
      const image = await send('Page.captureScreenshot', { format: 'png' })
      const colors = await evaluate(`(async () => {
        const bitmap = await createImageBitmap(await (await fetch('data:image/png;base64,${image.data}')).blob())
        const ctx = new OffscreenCanvas(48, 32).getContext('2d')
        ctx.drawImage(bitmap, 0, 0, 48, 32)
        bitmap.close()
        const { data } = ctx.getImageData(0, 0, 48, 32)
        const colors = new Set()
        for (let i = 0; i < data.length; i += 4) colors.add((data[i] >> 3) << 10 | (data[i+1] >> 3) << 5 | data[i+2] >> 3)
        return colors.size
      })()`)
      return colors > 12
    }, 'visible 3D scene')
  } finally {
    await evaluate("document.querySelector('#world').style.removeProperty('z-index'); true")
  }
}
function cdp(ws) {
  let id = 0
  const pending = new Map()
  const errors = []
  const workerErrors = []
  ws.addEventListener('message', event => {
    const message = JSON.parse(String(event.data))
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text)
    if (message.method === 'ServiceWorker.workerErrorReported') workerErrors.push(message.params.errorMessage)
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      errors.push(message.params.args.map(arg => arg.description || arg.value).join(' '))
    }
    if (!pending.has(message.id)) return
    const { resolve, reject } = pending.get(message.id)
    pending.delete(message.id)
    if (message.error) reject(new Error(message.error.message))
    else resolve(message.result)
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject })
    ws.send(JSON.stringify({ method, params, id }))
  })
  const evaluate = async expression => {
    const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true })
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? 'Evaluation failed')
    return response.result.value
  }
  return { send, evaluate, errors, workerErrors }
}
try {
  await eventually(() => fetch(entryUrl).then(response => response.ok), 'Worker entry page')
  await eventually(async () => (await fetch(debug + '/json/version')).ok, 'Chromium DevTools')
  const target = await (await fetch(debug + '/json/new?about:blank', { method: 'PUT' })).json()
  socket = new WebSocket(target.webSocketDebuggerUrl)
  await once(socket, 'open')
  const page = cdp(socket)
  const { send, evaluate, errors } = page
  await send('Runtime.enable')
  await send('Page.enable')
  await send('ServiceWorker.enable')
  if (duration) {
    await send('Emulation.setDeviceMetricsOverride', benchmarkMobile
      ? { width: 880, height: 514, deviceScaleFactor: 2, mobile: true }
      : { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false })
    if (benchmarkMobile) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  }
  if (process.env.DEADLINE_BACKEND) {
    const backend = JSON.stringify(process.env.DEADLINE_BACKEND)
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('deadline/preferences/v1',JSON.stringify({graphics:{backend:${backend}}})); } catch {}` })
  }
  const checkGpuFallback = process.env.DEADLINE_GPU_INIT_FAILURE === '1'
  // Exercise the real float swap chain on an SDR test machine. Only the
  // display capability is simulated, never the device or texture format.
  const hdrTest = process.env.DEADLINE_TEST_HDR
  if (hdrTest) {
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `
      const nativeMatch = window.matchMedia.bind(window)
      window.matchMedia = q => nativeMatch(q === '(dynamic-range: high)' ? 'all' : q)
      if (${hdrTest === 'reject'}) {
        const configure = GPUCanvasContext.prototype.configure
        GPUCanvasContext.prototype.configure = function (config) {
          if (config.toneMapping?.mode === 'extended') { window.hdrRejected = true; throw Error('HDR unavailable') }
          configure.call(this, config)
        }
      }` })
  }
  if (checkGpuFallback) {
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (typeof GPUCanvasContext !== 'undefined') {
      GPUCanvasContext.prototype.configure = function () {
        window.failedGpuConfigure = true
        throw new Error('Injected WebGPU initialization failure')
      }
    }` })
  }
  const firstPage = new URL(entryUrl)
  if (duration && process.env.DEADLINE_GPU_TIMING === '1') firstPage.searchParams.set('gpuTiming', '1')
  await send('Page.navigate', { url: firstPage.href })
  try {
    await eventually(() => evaluate("document.querySelector('#world')?.dataset.runtime?.includes('准备就绪')"), '3D engine')
  } catch (error) {
    console.error('Renderer', await evaluate("({url:location.href,title:document.title,state:document.readyState,text:document.body?.innerText?.slice(0,400)})"), errors)
    throw error
  }
  const checkModels = async () => {
    const actual = await evaluate("Array.from(['bikeModel','driverModel'], key => document.querySelector('#world').dataset[key])")
    assert.deepEqual(actual, ['vector', 'rider'].map(name => new URL('art/models/' + name + '.glb', entryUrl).pathname))
  }
  await checkModels()
  if (hdrTest) {
    const hdr = hdrTest !== 'reject'
    if (!hdr) assert.equal(await evaluate('window.hdrRejected'), true)
    assert.deepEqual(await evaluate(`(() => {
      const canvas = document.querySelector('#world')
      const config = canvas.getContext('webgpu').getConfiguration()
      return [canvas.dataset.dynamicRange, config.format, config.toneMapping.mode]
    })()`), hdr ? ['HDR', 'rgba16float', 'extended'] : ['SDR', await evaluate('navigator.gpu.getPreferredCanvasFormat()'), 'standard'])
  }
  const checkMenuPage = async kind => {
    assert.equal(await evaluate(`(() => {
      const panel = document.querySelector('#panel');
      const bounds = panel.getBoundingClientRect();
      return panel.open && panel.dataset.kind === ${JSON.stringify(kind)}
        && Math.abs(bounds.width - innerWidth) <= 1 && Math.abs(bounds.height - innerHeight) <= 1
        && panel.scrollWidth <= panel.clientWidth + 1;
    })()`), true, kind + ' fills the screen without horizontal scrolling')
  }
  const checkRaceLayout = async read => {
    assert.equal(await read(`(() => {
      const layout = document.querySelector('.match-layout')
      const [left, right] = getComputedStyle(layout).gridTemplateColumns.split(' ').map(parseFloat)
      const map = layout.querySelector('.arena-preview').getBoundingClientRect()
      const canvas = layout.querySelector('#arena-preview').getBoundingClientRect()
      const options = layout.querySelector('.match-scroll')
      const middle = layout.getBoundingClientRect().left + layout.clientWidth / 2
      if (layout.classList.contains('room-layout')) {
        const invite = layout.querySelector('.invite').getBoundingClientRect()
        const players = layout.querySelector('#room-roster').getBoundingClientRect()
        const colors = layout.querySelector('#room-color').getBoundingClientRect()
        if (invite.right > middle || invite.bottom > map.top || Math.abs(colors.top - map.top) > 1
          || Math.abs(players.height - invite.height) > 1 || players.bottom > colors.top) return false
      }
      return Math.abs(left - right) < 1 && map.right < middle && canvas.width > 100
        && Math.abs(canvas.width - canvas.height) < 1 && canvas.left >= map.left && canvas.right <= map.right
        && options.scrollWidth <= options.clientWidth + 1
        && [...layout.querySelectorAll('#room-roster, .color-picker, .match-fields, .match-rules, .actions, #guest-settings')]
          .every(element => element.getBoundingClientRect().left >= middle)
    })()`), true, 'map and invite stay on the left, players and race controls on the right')
    assert.equal(await read(`(async () => {
      const rules = document.querySelector('.match-rules')
      const controls = [...document.querySelectorAll('.color-picker, .opponents, .basic-rules, .match-rules summary, #match-form .actions')]
      const positions = () => controls.map(control => control.getBoundingClientRect().top)
      const before = positions()
      for (const open of [true, false]) {
        await new Promise(resolve => {
          rules.addEventListener('toggle', resolve, { once: true })
          rules.open = open
        })
        if (positions().some((top, i) => Math.abs(top - before[i]) > 1)) return false
      }
      return true
    })()`), true, 'opening and closing extra rules does not move existing controls')
  }
  if (browserRoom || server) {
    await evaluate("document.querySelector('#lan').click(); true")
    await eventually(() => evaluate("!!document.querySelector('#create-room')"), 'browser room controls')
    if (server) await evaluate(`document.querySelector('#server-mode').click(); document.querySelector('#server-address').value=${JSON.stringify(server)}; true`)
    await evaluate("document.querySelector('#create-room').click(); true")
    const invite = await eventually(() => evaluate("document.querySelector('#invite-link')?.value"), 'browser host creates room').catch(async error => {
      console.error('Host room', await evaluate("document.querySelector('#status')?.textContent"), errors)
      throw error
    })
    const params = new URL(invite).searchParams
    await checkMenuPage('room')
    await checkRaceLayout(evaluate)
    assert.match(params.get(server ? 'room' : 'peer'), /^[0-9A-Z]{6}$/)
    assert.equal(params.has('server'), !!server)
    const device = await (await fetch(debug + '/json/new?about:blank', { method: 'PUT' })).json()
    secondSocket = new WebSocket(device.webSocketDebuggerUrl)
    await once(secondSocket, 'open')
    const guest = cdp(secondSocket)
    await guest.send('Runtime.enable')
    await guest.send('Page.enable')
    await guest.send('Page.navigate', { url: invite })
    await eventually(() => guest.evaluate("document.querySelector('#room-code')?.value.length === 6"), 'invite prefills browser room')
    if (server) assert.equal(await guest.evaluate("document.querySelector('#server-address').value"), params.get('server'))
    await guest.evaluate("document.querySelector('#driver-name').value='Guest'; document.querySelector('#join-form').requestSubmit(); true")
    await eventually(() => evaluate("document.querySelectorAll('.players > div').length === 2"), 'guest joins browser room')
    await eventually(() => guest.evaluate("!!document.querySelector('#guest-settings .match-rules')"), 'guest sees race settings')
    await checkRaceLayout(guest.evaluate)
    await evaluate("document.querySelector('[data-cycle=\"1\"]').click(); document.querySelector('#apply-room').click(); true")
    const arenaName = await evaluate("document.querySelector('[name=arena]').selectedOptions[0].text")
    await eventually(() => guest.evaluate(`document.querySelector('#arena-name')?.textContent === ${JSON.stringify(arenaName)}`), 'guest map follows host selection')
    if (server) await evaluate("document.querySelector('[name=rule-rounds]').value='1'; true")
    await evaluate("document.querySelector('#match-form').requestSubmit(); true")
    await eventually(() => guest.evaluate("document.querySelector('#hud')?.hidden === false"), 'browser host starts race')
    await guest.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'w', code: 'KeyW', windowsVirtualKeyCode: 87 })
    await eventually(() => guest.evaluate("Number(document.querySelector('#speed').textContent) > 72"), 'guest drives')
    await eventually(() => guest.evaluate("/ms$/.test(document.querySelector('#stats').textContent)"), 'room RTT')
    await guest.evaluate("document.querySelector('#pause').click(); true")
    assert.equal(await guest.evaluate("!!document.querySelector('#restart-round')"), false, 'guests cannot restart')
    await guest.evaluate("document.querySelector('#continue').click(); true")
    await evaluate("document.querySelector('#pause').click(); document.querySelector('#restart-round').click(); true")
    assert.equal(await evaluate("document.querySelector('#panel').dataset.kind"), 'restart')
    await evaluate("document.querySelector('#cancel-restart').click(); document.querySelector('#restart-round').click(); document.querySelector('#confirm-restart').click(); true")
    await eventually(() => evaluate("!document.querySelector('#panel').open"), 'host restart accepted')
    await eventually(() => guest.evaluate("document.querySelector('#race-status').dataset.phase === 'countdown' && Number(document.querySelector('#speed').textContent) === 0"), 'guest returns to starting grid')
    await guest.send('Page.reload')
    await eventually(() => guest.evaluate("document.querySelector('#hud')?.hidden === false"), 'browser room seat restored after reload')
    await send('Page.bringToFront')
    await evaluate("document.querySelector('#pause').click(); document.querySelector('#quit').click(); true")
    if (server) {
      await guest.send('Page.bringToFront')
      await eventually(() => guest.evaluate("!!document.querySelector('#rematch')"), 'remaining player can reset the room')
      await guest.evaluate("document.querySelector('#rematch').click(); true")
      await eventually(() => guest.evaluate("!!document.querySelector('#match-form')"), 'room ownership transferred')
      await guest.evaluate("document.querySelector('#close-panel').click(); true")
    } else await eventually(() => guest.evaluate("document.querySelector('#hud')?.hidden === true"), 'host closes browser room')
    assert.deepEqual(errors, [])
    assert.deepEqual(guest.errors, [])
    console.log(server ? 'Dedicated server smoke passed with seat recovery and host transfer.' : 'P2P room smoke passed.')
  } else if (duration) {
    console.log('Renderer', await evaluate("[document.querySelector('#world').dataset.runtime,JSON.parse(document.querySelector('#world').dataset.gpu)]"))
    await benchmark(send, evaluate)
    await assertVisibleScene(send, evaluate)
    assert.deepEqual(errors, [])
  } else {
    if (checkGpuFallback) {
      assert.equal(await evaluate('window.failedGpuConfigure'), true)
      assert.match(await evaluate("document.querySelector('#world').dataset.runtime"), /^WEBGL 2 .*WebGPU 不可用/)
    }
    const assertBackend = async () => {
      if (!process.env.DEADLINE_EXPECT_BACKEND) return
      const runtime = await evaluate("document.querySelector('#world').dataset.runtime")
      assert.ok(runtime.startsWith(process.env.DEADLINE_EXPECT_BACKEND + ' ·'), runtime)
    }
    await assertBackend()
    await assertVisibleScene(send, evaluate)
    await evaluate("document.querySelector('#settings').click(); true")
    await checkMenuPage('settings')
    await evaluate("document.querySelector('#test-hdr').click(); true")
    assert.ok(await evaluate(`(() => {
      const test = document.querySelector('#hdr-test')
      const hdr = document.querySelector('#world').dataset.dynamicRange === 'HDR'
      return test.open && !test.querySelector('.hdr-pattern').hidden && test.querySelector('#compare-white').hidden === !hdr
    })()`), 'highlight check follows the active output')
    await evaluate("document.querySelector('#hdr-test header button').click(); true")
    assert.equal(await evaluate("document.querySelector('[name=backend]').value"),
      process.env.DEADLINE_BACKEND === 'webgl' ? 'webgl' : 'webgpu')
    assert.equal(await evaluate("getComputedStyle(document.querySelector('#preferences')).gridTemplateColumns.split(' ').length >= 2"),
      true, 'desktop settings use multiple columns')
    await evaluate("document.querySelector('[data-tab=input]').click(); true")
    assert.equal(await evaluate("document.querySelector('[data-tab=input]').getAttribute('aria-current')==='true' && !!document.querySelector('#pad-device')"), true)
    const desktop = await evaluate("({ width: innerWidth, height: innerHeight })")
    const waitForSize = ({ width, height }) => eventually(() => evaluate(
      `innerWidth === ${width} && innerHeight === ${height}`), `resize to ${width}×${height}`)
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 760, deviceScaleFactor: 1, mobile: false })
    await waitForSize({ width: 390, height: 760 })
    await evaluate("document.querySelector('[data-tab=touch]').click(); document.querySelector('#preferences details').open = true; true")
    assert.equal(await evaluate(`(() => {
      const panel = document.querySelector('#panel');
      return panel.scrollWidth <= innerWidth + 1 && panel.scrollHeight > panel.clientHeight && !!document.querySelector('#layout');
    })()`), true, 'phone settings scroll vertically without clipping the controls')
    await evaluate("document.querySelector('#close-panel').click(); true")
    for (const size of [{ width: 480, height: 320 }, { width: 568, height: 320 }, { width: 667, height: 375 }, null]) {
      if (size) await send('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 1, mobile: false })
      else await send('Emulation.clearDeviceMetricsOverride')
      await waitForSize(size ?? desktop)
      await evaluate("document.querySelector('#solo').click(); true")
      await checkMenuPage('solo')
      await checkRaceLayout(evaluate)
      assert.equal(await evaluate(`(() => {
        const arena = document.querySelector('.arena-picker select')
        const context = document.createElement('canvas').getContext('2d')
        context.font = getComputedStyle(arena).font
        return [...arena.options].every(option => context.measureText(option.text).width <= arena.clientWidth)
      })()`), true, 'arena names fit between the previous and next buttons')
      assert.equal(await evaluate(`(() => {
        const form = document.querySelector('#match-form')
        const controls = ['[name=bots]', '[name=rule-lives]', '[name=rule-rounds]', '[name=rule-trailTime]', '[type=submit]']
        return controls.every(selector => {
          const bounds = form.querySelector(selector).getBoundingClientRect()
          return bounds.width > 0 && bounds.top >= 0 && bounds.bottom <= innerHeight
        })
      })()`), true, 'quick race settings and start button fit in the first view')
      assert.equal(await evaluate(`(() => {
        const map = document.querySelector('#arena-preview')
        const before = map.getBoundingClientRect()
        const rules = document.querySelector('.match-rules')
        const options = document.querySelector('.match-scroll')
        rules.open = true
        options.scrollTop = options.scrollHeight
        const after = map.getBoundingClientRect()
        const start = document.querySelector('#match-form [type=submit]').getBoundingClientRect()
        const fits = before.top === after.top && before.width === after.width
          && options.getBoundingClientRect().bottom <= start.top && start.bottom <= innerHeight
        rules.open = false
        options.scrollTop = 0
        return fits
      })()`), true, 'expanding and scrolling race rules leaves map and start button in place')
      await evaluate("document.querySelector('#reset-solo').focus(); true")
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 })
      assert.equal(await evaluate("document.activeElement.matches('.match-rules summary')"), true, 'navigation skips collapsed rules')
      await evaluate("document.querySelector('[name=difficulty]').focus()")
      for (const type of ['keyDown', 'keyUp']) {
        await send('Input.dispatchKeyEvent', { type, key: 'End', code: 'End', windowsVirtualKeyCode: 35 })
      }
      assert.equal(await evaluate(`(() => {
        const form = document.querySelector('#match-form')
        const before = new FormData(form)
        form.querySelector('[name=rule-trailTime] + button').click()
        const after = new FormData(form)
        return Number(after.get('rule-trailTime')) === Number(before.get('rule-trailTime')) + .5
          && after.get('difficulty') === '3' && form.querySelector('.difficulty .selected').textContent === '专家' && form.checkValidity()
      })()`), true, 'quick controls change the submitted race configuration')
      await evaluate("document.querySelector('#close-panel').click(); true")
      await evaluate("document.querySelector('#lan').click(); true")
      await checkMenuPage('lan')
      await evaluate("document.querySelector('#server-mode').click(); true")
      await checkMenuPage('lan')
      assert.equal(await evaluate(`!document.querySelector('#server-field').hidden
        && document.querySelector('#create-room').getBoundingClientRect().bottom <= innerHeight
        && document.querySelector('#join-form [type=submit]').getBoundingClientRect().bottom <= innerHeight`),
        true, 'landscape and desktop room actions are visible without scrolling')
      await evaluate("document.querySelector('#close-panel').click(); true")
    }
    const scope = new URL('.', entryUrl).href
    try {
      await eventually(() => evaluate(`navigator.serviceWorker.getRegistration().then(registration =>
        registration?.scope === ${JSON.stringify(scope)} && !!navigator.serviceWorker.controller)`), 'scoped static offline cache', 60_000)
    } catch (error) {
      console.error('Service worker', await evaluate(`navigator.serviceWorker.getRegistration().then(registration => ({
        page: document.readyState, scope: registration?.scope, installing: registration?.installing?.state,
        waiting: registration?.waiting?.state, active: registration?.active?.state,
      }))`), page.workerErrors)
      throw error
    }
    await send('Network.enable')
    await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    await send('Page.reload')
    await eventually(() => evaluate("document.querySelector('#world')?.dataset.runtime?.includes('准备就绪')"), 'static offline reopen')
    await checkModels()
    await assertBackend()
    await checkMusicSharing(evaluate)
    await evaluate("document.querySelector('#solo').click(); document.querySelector('#match-form').requestSubmit(); true")
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'w', code: 'KeyW', windowsVirtualKeyCode: 87 })
    await eventually(() => evaluate("!document.querySelector('#hud')?.hidden && Number(document.querySelector('#speed').textContent)>72"), 'static offline AI race')
    await assertVisibleScene(send, evaluate)
    // Chrome can consume Escape to unlock the pointer without sending the page a keydown.
    await send('Page.bringToFront')
    await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    assert.equal(await evaluate(`new Promise((resolve, reject) => {
      const canvas = document.querySelector('#world')
      document.addEventListener('pointerlockchange', () => resolve(document.pointerLockElement === canvas), { once: true })
      canvas.requestPointerLock().catch(reject)
    })`), true)
    const cameraYaw = () => evaluate("Number(document.querySelector('#world').dataset.lookYaw)")
    await evaluate("document.dispatchEvent(new MouseEvent('mousemove', { movementX: 150, movementY: -45 }))")
    const beforePause = await cameraYaw()
    assert.ok(Math.abs(beforePause) > 0, 'mouse look rotates the race camera')
    for (const type of ['rawKeyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
    }
    await eventually(() => evaluate("!document.pointerLockElement && document.querySelector('#panel[open]')?.dataset.kind === 'pause'"), 'one Escape unlocks the mouse and pauses the race')
    assert.equal(await cameraYaw(), beforePause, 'unlocking the mouse preserves the paused view')
    await evaluate("document.querySelector('#continue').click(); true")
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
    assert.equal(await cameraYaw(), beforePause, 'resuming preserves the camera angle')
    await evaluate("document.querySelector('#pause').click(); true")
    assert.equal(await cameraYaw(), beforePause, 'the pause button preserves the camera angle')
    await evaluate("document.querySelector('#restart-round').click(); true")
    await eventually(() => evaluate("!document.querySelector('#panel').open && document.querySelector('#race-status').dataset.phase === 'countdown' && Number(document.querySelector('#speed').textContent) === 0"), 'offline restart returns to grid')
    assert.equal(await cameraYaw(), 0, 'restarting the race recenters the camera')
    await eventually(() => evaluate("document.querySelector('#race-status').dataset.phase === 'playing'"), 'restarted solo race runs')
    assert.deepEqual(checkGpuFallback
      ? errors.filter(error => !String(error).includes('A fatal error occurred during WebGPU creation/initialization.')) : errors, [])
    console.log('Static browser smoke passed: scoped resources, offline cache, AI race.')
  }
} finally {
  const exited = browser.exitCode === null ? once(browser, 'exit') : Promise.resolve()
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ id: 0, method: 'Browser.close' }))
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 900))])
  }
  socket?.close()
  secondSocket?.close()
  browser.kill()
  if ((!duration || process.env.DEADLINE_SCREENSHOTS) && dirname(resolve(profile)) === resolve(tmpdir())
      && basename(profile).startsWith('deadline-chrome-')) {
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 2000))])
    await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }).catch(console.warn)
  }
}

