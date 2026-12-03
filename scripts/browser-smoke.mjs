import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer, isIPv4 } from 'node:net'
import { createHash, X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { get as httpsGet } from 'node:https'
import { networkInterfaces, tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const staticUrl = process.env.DEADLINE_STATIC_TEST_URL
const browserRoom = !!staticUrl && process.env.DEADLINE_BROWSER_ROOM_TEST === '1'
const tlsIp = process.env.DEADLINE_TEST_TLS_IP
assert.ok(!tlsIp || (!staticUrl && isIPv4(tlsIp)
  && Object.values(networkInterfaces()).flat().some(address => address?.address === tlsIp)),
'TLS smoke requires an IPv4 address assigned to this computer and the LAN server')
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
const port = await reservePort()
let debugPort = await reservePort()
while (debugPort === port) debugPort = await reservePort()
const debug = 'http://127.0.0.1:' + debugPort
const config = {}
let certificate
let fingerprint
if (tlsIp) {
  let tlsPort = await reservePort()
  while (tlsPort === port || tlsPort === debugPort) tlsPort = await reservePort()
  const key = join(profile, 'deadline-test-key.pem'), cert = join(profile, 'deadline-test-cert.pem')
  const bundled = 'C:/Program Files/Git/usr/bin/openssl.exe'
  const openssl = process.env.OPENSSL_PATH ?? (existsSync(bundled) ? bundled : 'openssl')
  const generated = spawnSync(openssl, ['req', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1',
    '-subj', '/CN=' + tlsIp, '-addext', 'subjectAltName=IP:' + tlsIp, '-keyout', key, '-out', cert], { windowsHide: true })
  assert.equal(generated.status, 0, generated.error?.message ?? generated.stderr?.toString())
  certificate = await readFile(cert)
  const spki = new X509Certificate(certificate).publicKey.export({ type: 'spki', format: 'der' })
  fingerprint = createHash('sha256').update(spki).digest('base64')
  config.bind = tlsIp
  config.tls = { host: tlsIp, port: tlsPort, key, cert }
}
const origin = tlsIp ? 'https://' + tlsIp + ':' + config.tls.port : 'http://127.0.0.1:' + port
const entryUrl = staticUrl ?? origin
const configPath = join(profile, 'deadline-test-config.json')
await writeFile(configPath, JSON.stringify(config))
const host = staticUrl ? undefined : spawn(process.execPath, ['server/index.mjs'], {
  env: { ...process.env, PORT: String(port), DEADLINE_CONFIG: configPath }, stdio: 'inherit',
})
const hardware = process.env.DEADLINE_GPU === '1'
const duration = Number(process.env.DEADLINE_BENCHMARK_SECONDS ?? '0')
const benchmarkMobile = process.env.DEADLINE_BENCHMARK_IPAD_VIEWPORT === '1'
// Keep the test host reachable and reject every proxied connection, including
// requests addressed to public IPs. No host network settings are changed.
const closedProxy = createServer(socket => socket.destroy())
closedProxy.listen(0, '127.0.0.1')
await once(closedProxy, 'listening')
const proxy = 'http://127.0.0.1:' + closedProxy.address().port
const browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=' + debugPort, '--user-data-dir=' + profile,
  '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-crash-reporter', '--disable-breakpad',
  ...(!staticUrl || new URL(staticUrl).hostname === '127.0.0.1'
    ? ['--proxy-server=' + proxy, '--proxy-bypass-list=localhost;127.0.0.1' + (tlsIp ? ';' + tlsIp : '')] : []),
  ...(fingerprint ? ['--ignore-certificate-errors-spki-list=' + fingerprint] : []),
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
    document.querySelector('#solo').click(); Object.entries({'bots':7,'rule-lives':999,'rule-rounds':1,'rule-trailTime':600,
    'rule-shrinkStart':${Math.max(30, Math.floor(duration * .68))},'rule-shrinkDuration':20,'rule-shrinkHold':10,
    'rule-shrinkSpeed':.22,'rule-respawnTime':.3}).forEach(([name,value])=>document.querySelector('[name='+name+']').value=value);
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
  await eventually(() => certificate ? new Promise((resolve, reject) => {
    httpsGet(entryUrl, { ca: certificate }, response => { response.resume(); resolve(response.statusCode === 200) }).on('error', reject)
  }) : fetch(entryUrl).then(response => response.ok), 'production server')
  await eventually(async () => (await fetch(debug + '/json/version')).ok, 'Chromium DevTools')
  const target = await (await fetch(debug + '/json/new?about:blank', { method: 'PUT' })).json()
  socket = new WebSocket(target.webSocketDebuggerUrl)
  await once(socket, 'open')
  const page = cdp(socket)
  const { send, evaluate, errors } = page
  await send('Runtime.enable')
  await send('Page.enable')
  if (staticUrl) await send('ServiceWorker.enable')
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
  if (tlsIp) await eventually(() => evaluate(`location.protocol === 'https:' && window.isSecureContext
    && typeof navigator.getGamepads === 'function' && typeof DeviceOrientationEvent === 'function' && 'wakeLock' in navigator`),
  'LAN HTTPS secure context and input APIs')
  try {
    await eventually(() => evaluate("document.querySelector('#runtime')?.textContent.includes('准备就绪')"), '3D engine')
  } catch (error) {
    console.error('Renderer', await evaluate("({url:location.href,title:document.title,state:document.readyState,text:document.body?.innerText?.slice(0,400)})"), errors)
    throw error
  }
  const bikePath = new URL('art/models/vector.glb', entryUrl.endsWith('/') ? entryUrl : entryUrl + '/').pathname
  await eventually(() => evaluate(`document.querySelector('#world')?.dataset.bikeModel===${JSON.stringify(bikePath)}`), 'packaged bike')
  if (browserRoom) {
    await evaluate("document.querySelector('#lan').click(); document.querySelector('#create-room').click(); true")
    const invite = await eventually(() => evaluate("document.querySelector('#invite-link')?.value"), 'browser host creates room').catch(async error => {
      console.error('Host room', await evaluate("document.querySelector('#status')?.textContent"), errors)
      throw error
    })
    assert.match(invite, /\/deadline\/\?peer=[0-9a-f]{16}$/)
    const device = await (await fetch(debug + '/json/new?about:blank', { method: 'PUT' })).json()
    secondSocket = new WebSocket(device.webSocketDebuggerUrl)
    await once(secondSocket, 'open')
    const guest = cdp(secondSocket)
    await guest.send('Runtime.enable')
    await guest.send('Page.enable')
    await guest.send('Page.navigate', { url: invite })
    await eventually(() => guest.evaluate("document.querySelector('#room-code')?.value.length === 16"), 'invite prefills browser room')
    await guest.evaluate("document.querySelector('#driver-name').value='Guest'; document.querySelector('#join-form').requestSubmit(); true")
    await eventually(() => evaluate("document.querySelectorAll('.players > div').length === 2"), 'guest joins browser room')
    await evaluate("document.querySelector('#match-form').requestSubmit(); true")
    await eventually(() => guest.evaluate("document.querySelector('#hud')?.hidden === false"), 'browser host starts race')
    await guest.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'w', code: 'KeyW', windowsVirtualKeyCode: 87 })
    await eventually(() => guest.evaluate("Number(document.querySelector('#speed').textContent) > 72"), 'guest drives through WebRTC')
    await eventually(() => guest.evaluate("/ms$/.test(document.querySelector('#stats').textContent)"), 'WebRTC RTT')
    await guest.send('Page.reload')
    await eventually(() => guest.evaluate("document.querySelector('#hud')?.hidden === false"), 'browser room seat restored after reload')
    await send('Page.bringToFront')
    await evaluate("document.querySelector('#pause').click(); document.querySelector('#quit').click(); true")
    await eventually(() => guest.evaluate("document.querySelector('#hud')?.hidden === true"), 'host closes browser room')
    assert.deepEqual(errors, [])
    assert.deepEqual(guest.errors, [])
    console.log('Browser room smoke passed: create, invite, WebRTC race, seat resume and host close.')
  } else if (staticUrl) {
    if (checkGpuFallback) {
      assert.equal(await evaluate('window.failedGpuConfigure'), true)
      assert.match(await evaluate("document.querySelector('#runtime').textContent"), /^WEBGL 2 .*WebGPU 不可用/)
    }
    const assertBackend = async () => {
      if (!process.env.DEADLINE_EXPECT_BACKEND) return
      const runtime = await evaluate("document.querySelector('#runtime').textContent")
      assert.ok(runtime.startsWith(process.env.DEADLINE_EXPECT_BACKEND + ' ·'), runtime)
    }
    await assertBackend()
    await assertVisibleScene(send, evaluate)
    await evaluate("document.querySelector('#lan').click(); true")
    assert.equal(await evaluate("!!document.querySelector('#create-room') && !!document.querySelector('#join-form')"), true)
    await evaluate("document.querySelector('#close-panel').click(); true")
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
    await eventually(() => evaluate("document.querySelector('#runtime')?.textContent.includes('准备就绪')"), 'static offline reopen')
    await assertBackend()
    await evaluate("document.querySelector('#solo').click(); document.querySelector('#match-form').requestSubmit(); true")
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'w', code: 'KeyW', windowsVirtualKeyCode: 87 })
    await eventually(() => evaluate("!document.querySelector('#hud')?.hidden && Number(document.querySelector('#speed').textContent)>72"), 'static offline AI race')
    await assertVisibleScene(send, evaluate)
    assert.deepEqual(checkGpuFallback
      ? errors.filter(error => !String(error).includes('A fatal error occurred during WebGPU creation/initialization.')) : errors, [])
    console.log('Static browser smoke passed: scoped resources, offline cache, AI race.')
  } else if (duration) {
    console.log('Renderer', await evaluate("[document.querySelector('#runtime').textContent,JSON.parse(document.querySelector('#world').dataset.gpu)]"))
    await benchmark(send, evaluate)
    await assertVisibleScene(send, evaluate)
    assert.deepEqual(errors, [])
  } else {
  await eventually(() => evaluate("navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)"), 'offline cache')
  const capture = async label => {
    if (!process.env.DEADLINE_SCREENSHOTS) return
    const image = await send('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(process.env.DEADLINE_SCREENSHOTS, label + '.png'), Buffer.from(image.data, 'base64'))
  }
  await capture('deadline-home')
  await evaluate("document.querySelector('#settings').click(); true")
  assert.equal(await evaluate("!!document.querySelector('[name=fov], [name=speedFx]')"), false, 'the racing field of view and orbit distance are fixed')
  await evaluate("const f=document.querySelector('[name=backend]'); f.value='webgl'; f.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('#close-panel').click(); true")
  await send('Page.reload')
  await eventually(() => evaluate("document.querySelector('#runtime')?.textContent.includes('WEBGL 2 · 准备就绪')"), 'WebGL fallback')
  await evaluate("document.querySelector('#settings').click(); document.querySelector('[data-tab=input]').click(); document.querySelector('[data-bind=\"keys:rear\"]').click(); true")
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'r', code: 'KeyR', windowsVirtualKeyCode: 82 })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'r', code: 'KeyR', windowsVirtualKeyCode: 82 })
  await eventually(() => evaluate("JSON.parse(localStorage.getItem('deadline/preferences/v1')).keys.rear[0]==='KeyR'"), 'rebind rear camera')
  await evaluate("const field=document.querySelector('[name=mouseSensitivity]'); field.value='1.5'; field.dispatchEvent(new Event('input',{bubbles:true})); true")
  assert.equal(await evaluate("JSON.parse(localStorage.getItem('deadline/preferences/v1')).mouseSensitivity"), 1.5)
  await evaluate("document.querySelector('#close-panel').click(); true")
  await evaluate(`window.countdownTones=[]; const start=OscillatorNode.prototype.start;
    OscillatorNode.prototype.start=function(...args){ if([560,740,988].includes(this.frequency.value)) window.countdownTones.push(this.frequency.value); return start.apply(this,args) };
    document.querySelector('#solo').click(); document.querySelector('[name=arena]').value='relay'; document.querySelector('[name=bots]').value='1';
    const color=document.querySelector('#driver-color'); color.value='4'; color.dispatchEvent(new Event('change')); document.querySelector('#match-form').requestSubmit(); true`)
  await eventually(() => evaluate("!document.querySelector('#hud').hidden && document.querySelector('#race-map').textContent==='回路港'"), 'solo worker')
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'w', code: 'KeyW', windowsVirtualKeyCode: 87 })
  await eventually(() => evaluate("Number(document.querySelector('#speed').textContent)>72"), 'accelerating')
  assert.equal(await evaluate("document.querySelector('#teams .team').style.getPropertyValue('--team')"), '#57ffa7')
  await eventually(() => evaluate("window.countdownTones.includes(560) && window.countdownTones.includes(988)"), 'countdown and start sounds')
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'r', code: 'KeyR', windowsVirtualKeyCode: 82 })
  await eventually(() => evaluate("document.querySelector('#world').dataset.rear==='true'"), 'hold rear camera')
  await capture('deadline-rear')
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'r', code: 'KeyR', windowsVirtualKeyCode: 82 })
  await eventually(() => evaluate("document.querySelector('#world').dataset.rear==='false'"), 'release rear camera')
  await evaluate(`window.rearPadConnected=true; window.rearPadHeld=false;
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [{
      id:'Standard', index:0, connected:window.rearPadConnected, axes:[0],
      buttons:Array.from({length:17},(_,i)=>({value:i===11 && window.rearPadHeld ? 1 : 0}))
    }] }); true`)
  await new Promise(resolve => setTimeout(resolve, 150))
  await evaluate('window.rearPadHeld=true; true')
  await eventually(() => evaluate("document.querySelector('#world').dataset.rear==='true'"), 'standard gamepad rear view')
  await evaluate("window.dispatchEvent(new Event('blur')); true")
  await eventually(() => evaluate("document.querySelector('#world').dataset.rear==='false'"), 'focus loss releases rear view')
  await evaluate("window.dispatchEvent(new Event('focus')); true")
  await new Promise(resolve => setTimeout(resolve, 250))
  assert.equal(await evaluate("document.querySelector('#world').dataset.rear"), 'false', 'held gamepad input stays released after focus returns')
  await evaluate('window.rearPadConnected=false; true')
  await new Promise(resolve => setTimeout(resolve, 250))
  await evaluate('window.rearPadConnected=true; true')
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(await evaluate("document.querySelector('#world').dataset.rear"), 'false', 'reconnecting with a held button does not turn the camera')
  await evaluate('window.rearPadHeld=false; true')
  await new Promise(resolve => setTimeout(resolve, 150))
  await evaluate('window.rearPadHeld=true; true')
  await eventually(() => evaluate("document.querySelector('#world').dataset.rear==='true'"), 'gamepad re-arms after release')
  await evaluate('window.rearPadConnected=false; true')
  await eventually(() => evaluate("document.querySelector('#world').dataset.rear==='false'"), 'gamepad unplug releases rear view')
  await capture('deadline-chase')
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86 })
  await eventually(() => evaluate("document.querySelector('#world').dataset.view==='first'"), 'first-person camera')
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86 })
  await capture('deadline-race')
  await evaluate(`window.lockAttempts = []; document.querySelector('#world').requestPointerLock = options => {
    window.lockAttempts.push(options?.unadjustedMovement === true);
    return Promise.reject(new DOMException('Pointer lock unavailable', options ? 'NotSupportedError' : 'NotAllowedError'))
  }; true`)
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 550, y: 360, button: 'left', clickCount: 1 })
  await eventually(() => evaluate('JSON.stringify(window.lockAttempts) === "[true,false]"'), 'raw pointer lock and compatibility fallback')
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 625, y: 376, buttons: 1 })
  await eventually(() => evaluate("Math.abs(Number(document.querySelector('#world').dataset.lookYaw) - .3375) < .00001"), 'scaled mouse movement')
  await new Promise(resolve => setTimeout(resolve, 160))
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 700, y: 392, buttons: 1 })
  await eventually(() => evaluate("Math.abs(Number(document.querySelector('#world').dataset.lookYaw) - .675) < .00001"), 'equal mouse deltas at different intervals')
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 700, y: 392, button: 'left', clickCount: 1 })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'w', code: 'KeyW', windowsVirtualKeyCode: 87 })
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await eventually(() => evaluate("!!document.querySelector('#continue') && document.querySelector('#panel').open"), 'keyboard pause')
  await evaluate(`window.padButton = -1; Object.defineProperty(navigator, 'getGamepads', {configurable:true, value:()=>
    ['Standard', 'Extended'].map((id,index)=>({id,index,connected:true,mapping:'standard',axes:[0,0],
      buttons:Array.from({length:24},(_,i)=>({value:index===1 && i===window.padButton ? 1 : 0}))}))});
    document.querySelector('#race-config').click(); document.querySelector('[data-tab=input]').click();
    const picker=document.querySelector('#pad-device'); picker.selectedIndex=2; picker.dispatchEvent(new Event('input',{bubbles:true}));
    document.querySelector('[data-bind="padMenu:pause"]').click(); window.padButton=21; true`)
  await eventually(() => evaluate("JSON.parse(localStorage.getItem('deadline/preferences/v1')).padMenu.pause==='b21'"), 'selected controller extended button')
  await evaluate("window.padButton=-1; document.querySelector('#close-panel').click(); true")
  await new Promise(resolve => setTimeout(resolve, 200))
  await evaluate('window.padButton=21; true')
  await eventually(() => evaluate("!document.querySelector('#panel').open"), 'extended pause button resumes')
  await evaluate('window.padButton=-1; true')
  await new Promise(resolve => setTimeout(resolve, 200))
  await evaluate('window.padButton=21; true')
  await eventually(() => evaluate("document.querySelector('#panel').open && !!document.querySelector('#continue')"), 'extended pause button opens menu')
  await evaluate("window.padButton=-1; document.querySelector('#continue').focus(); true")
  await evaluate('window.padButton=13; true')
  await eventually(() => evaluate("document.activeElement.id==='race-config'"), 'gamepad menu navigation')
  await evaluate("window.padButton=-1; document.querySelector('#quit').click(); document.querySelector('#lan').click(); document.querySelector('#create-room').click(); true")
  const invite = await eventually(() => evaluate(`[...(document.querySelector('#invite-link')?.options ?? [])]
    .find(o => new URL(o.value).origin === ${JSON.stringify(origin)})?.value`), 'host lobby')
  if (process.env.DEADLINE_SCREENSHOTS) {
    const png = await eventually(() => evaluate(`(() => {
      const c = document.querySelector('#qr');
      return c?.getContext('2d').getImageData(24,24,1,1).data[3] === 255 && c.toDataURL().split(',')[1];
    })()`), 'rendered invitation QR code')
    await writeFile(join(process.env.DEADLINE_SCREENSHOTS, 'deadline-qr.png'), Buffer.from(png, 'base64'))
    console.log('QR invitation:', await evaluate("document.querySelector('#invite-link').value"))
  }
  await evaluate(`window.previousInvite = document.querySelector('#invite-link');
    window.previousInvite.value = ${JSON.stringify(invite)};
    window.previousInvite.dispatchEvent(new Event('change'));
    document.querySelector('#apply-room').click(); true`)
  await eventually(() => evaluate("!!document.querySelector('#invite-link') && document.querySelector('#invite-link') !== window.previousInvite"), 'lobby refresh')
  assert.equal(await evaluate("document.querySelector('#invite-link').value"), invite, 'selected invitation survives lobby updates')
  const device = await (await fetch(debug + '/json/new?about:blank', { method: 'PUT' })).json()
  secondSocket = new WebSocket(device.webSocketDebuggerUrl)
  await once(secondSocket, 'open')
  const guest = cdp(secondSocket)
  await guest.send('Runtime.enable')
  await guest.send('Page.enable')
  await guest.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.testScreenLocks = [];
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: {
      async request(type) {
        if (type !== 'screen') throw new Error('Expected screen wake lock');
        const lock = new EventTarget();
        lock.released = false;
        lock.release = async () => {
          lock.released = true;
          lock.dispatchEvent(new Event('release'));
        };
        window.testScreenLocks.push(lock);
        return lock;
      }
    } });`
  })
  await guest.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 2, mobile: true,
    screenOrientation: { type: 'landscapePrimary', angle: 90 } })
  await guest.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await guest.send('Page.navigate', { url: invite })
  await eventually(() => guest.evaluate("document.querySelector('#join-form') && document.querySelector('#runtime').textContent.includes('准备就绪')"), 'mobile invitation')
  await guest.evaluate("document.querySelector('#join-form').requestSubmit(); true")
  await eventually(() => evaluate("document.querySelectorAll('.players > div').length===2"), 'mobile joining')
  await evaluate("document.querySelector('#match-form').requestSubmit(); true")
  await eventually(() => guest.evaluate("document.querySelector('#hud')?.hidden===false && document.querySelector('#touch')?.hidden===false"), 'mobile HUD')
  await eventually(() => guest.evaluate("document.querySelector('#screen-awake').dataset.state==='held'"), 'match acquires screen wake lock')
  const points = await guest.evaluate("['throttle','rear'].map((name,id)=>{const r=document.querySelector('.touch-'+name).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,id}})")
  await guest.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points })
  await eventually(() => guest.evaluate("Number(document.querySelector('#speed').textContent)>72"), 'touch throttle')
  await eventually(() => guest.evaluate("document.querySelector('#world').dataset.rear==='true'"), 'multitouch rear camera')
  await guest.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await eventually(() => guest.evaluate("document.querySelector('#world').dataset.rear==='false'"), 'multitouch release')
  await guest.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [points[0]] })
  await new Promise(resolve => setTimeout(resolve, 200))
  await guest.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await eventually(() => guest.evaluate("/ms$/.test(document.querySelector('#stats').textContent)"), 'network RTT sample')
  await guest.evaluate(`const create = URL.createObjectURL;
    URL.createObjectURL = blob => { window.performanceReport = blob.text(); return create.call(URL, blob) };
    document.querySelector('#report').click(); URL.createObjectURL = create; true`)
  const report = JSON.parse(await guest.evaluate('window.performanceReport'))
  assert.ok(report.rttSamples > 0 && Number.isFinite(report.p95RttMs))
  assert.ok(report.inputBySource.touch.samples > 0 && Number.isFinite(report.inputBySource.touch.p95Ms))
  await send('Page.bringToFront')
  await eventually(() => guest.evaluate("document.hidden && window.testScreenLocks[0].released"), 'screen lock releases when hidden')
  await guest.send('Page.bringToFront')
  await eventually(() => guest.evaluate("!document.hidden && window.testScreenLocks.length >= 2 && document.querySelector('#screen-awake').dataset.state==='held'"), 'screen lock returns in foreground')
  if (process.env.DEADLINE_SCREENSHOTS) {
    const image = await guest.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(process.env.DEADLINE_SCREENSHOTS, 'deadline-touch.png'), Buffer.from(image.data, 'base64'))
  }
  await guest.send('Network.enable')
  await guest.send('Network.setBypassServiceWorker', { bypass: true })
  await guest.send('Fetch.enable', { patterns: [{ urlPattern: '*/art/models/vector.glb', requestStage: 'Request' }] })
  let delayedBikeRequest
  let framesWhileLoading = 0
  const measureLoading = event => {
    const { method, params } = JSON.parse(String(event.data))
    if (method === 'Fetch.requestPaused') delayedBikeRequest = params.requestId
    if (method === 'Network.webSocketFrameReceived' && delayedBikeRequest
      && params.response.payloadData.includes('"kind":"compact-frame"')) framesWhileLoading++
  }
  secondSocket.addEventListener('message', measureLoading)
  await guest.send('Page.reload')
  await eventually(() => delayedBikeRequest && framesWhileLoading > 5, 'resume receives match deltas while the vehicle asset is loading')
  await guest.send('Fetch.continueRequest', { requestId: delayedBikeRequest })
  secondSocket.removeEventListener('message', measureLoading)
  await guest.send('Fetch.disable')
  await eventually(() => guest.evaluate("document.querySelector('#hud')?.hidden===false && document.querySelector('#touch')?.hidden===false"), 'reconnect after reload')
  await eventually(() => guest.evaluate("document.querySelector('#screen-awake').dataset.state==='held'"), 'rejoined seat acquires the screen lock')
  await guest.evaluate(`window.seatTakeover = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/match');
    const seat = JSON.parse(sessionStorage.getItem('deadline/seat/v1'));
    window.seatTakeover.addEventListener('open', () => window.seatTakeover.send(JSON.stringify({ kind:'resume', ...seat }))); true`)
  await eventually(() => guest.evaluate("document.querySelector('#hud').hidden && !sessionStorage.getItem('deadline/seat/v1')"), 'replaced tab releases its seat without retrying')
  assert.equal(await guest.evaluate('window.seatTakeover.readyState'), 1, 'the new connection owns the seat')
  await eventually(() => guest.evaluate("window.testScreenLocks.at(-1)?.released"), 'losing the seat releases the screen lock')
  await guest.evaluate("window.seatTakeover.send(JSON.stringify({kind:'leave'})); window.seatTakeover.close(); true")
  const replacement = await readFile(new URL('../examples/art-manifest.json', import.meta.url))
  await guest.send('Network.enable')
  await guest.send('Network.setBypassServiceWorker', { bypass: true })
  await guest.send('Fetch.enable', { patterns: [{ urlPattern: '*/art/manifest.json', requestStage: 'Request' }] })
  secondSocket.addEventListener('message', event => {
    const message = JSON.parse(String(event.data))
    if (message.method !== 'Fetch.requestPaused') return
    void guest.send('Fetch.fulfillRequest', { requestId: message.params.requestId, responseCode: 200, body: replacement.toString('base64'),
      responseHeaders: [{ name: 'Content-Type', value: 'application/json' }] })
  })
  await guest.send('Page.navigate', { url: origin })
  await eventually(() => guest.evaluate("document.querySelector('#world')?.dataset.bikeModel==='/art/examples/ion-bike.glb' && document.querySelector('#world')?.dataset.arenaModel==='/art/examples/ion-deck.glb'"), 'replaceable assets')
  await guest.evaluate(`document.querySelector('#settings').click(); document.querySelector('[data-tab=touch]').click();
    Object.defineProperty(DeviceOrientationEvent, 'requestPermission', { configurable:true, value:async () => 'granted' });
    document.querySelector('#gyro').click();
    setTimeout(() => window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', {beta: 0, gamma: 0})), 100); true`)
  await eventually(() => guest.evaluate("document.querySelector('#touch').dataset.mode==='gyro'"), 'gyroscope permission and calibration')
  await guest.evaluate(`Object.defineProperty(DeviceOrientationEvent, 'requestPermission', { configurable:true, value:async () => 'denied' });
    document.querySelector('#gyro').click(); true`)
  await eventually(() => guest.evaluate("document.querySelector('#touch').dataset.mode==='joystick'"), 'gyroscope denial preserves touch steering')
  await guest.evaluate("document.querySelector('#close-panel').click(); true")
  await guest.evaluate(`window.playedExplosion = false;
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (Math.abs((this.buffer?.duration ?? 0) - .52) < .001) window.playedExplosion = true;
      return start.apply(this, args);
    };
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...args) {
      if (message.kind === 'start') this.addEventListener('message', event => { window.soloTick = event.data.tick });
      if (message.kind === 'input') window.soloInputs = (window.soloInputs ?? 0) + 1;
      return post.call(this, message, ...args);
    };
    window.fastWakeups = 0;
    const schedule = window.setTimeout;
    window.setTimeout = function (callback, delay, ...args) {
      if (typeof callback === 'function' && delay <= 5) {
        return schedule.call(window, (...values) => { window.fastWakeups++; callback.apply(window, values) }, delay, ...args);
      }
      return schedule.call(window, callback, delay, ...args);
    }; true`)
  await guest.evaluate("document.querySelector('#solo').click(); Object.entries({'bots':1,'rule-lives':1,'rule-rounds':1,'rule-shrinkStart':0,'rule-shrinkDuration':0,'rule-shrinkHold':0,'rule-shrinkSpeed':100,'rule-outsideTime':.2}).forEach(([name,value])=>document.querySelector('[name='+name+']').value=value);document.querySelector('#match-form').requestSubmit(); true")
  await eventually(() => guest.evaluate('Number.isFinite(window.soloTick)'), 'solo countdown before layout edit')
  await guest.evaluate("document.querySelector('#pause').click(); document.querySelector('#race-config').click(); document.querySelector('[data-tab=touch]').click(); document.querySelector('#layout').click(); true")
  const rear = await guest.evaluate("(()=>{const r=document.querySelector('.touch-rear').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,id:4}})()")
  await guest.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [rear] })
  await guest.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...rear, x: rear.x - 90 }] })
  await guest.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  const savedLeft = await guest.evaluate("JSON.parse(localStorage.getItem('deadline/preferences/v1')).positions.rear.x")
  assert.ok(savedLeft < 75, `touch drag saved the rear button position: ${savedLeft}`)
  const pausedWakeups = await guest.evaluate('window.fastWakeups')
  await new Promise(resolve => setTimeout(resolve, 250))
  assert.ok(await guest.evaluate('window.fastWakeups') - pausedWakeups < 5, 'layout editing stops the input wakeups')
  await send('Page.bringToFront')
  await eventually(() => guest.evaluate('document.hidden'), 'layout editor backgrounded')
  await guest.send('Page.bringToFront')
  await eventually(() => guest.evaluate('!document.hidden'), 'layout editor foregrounded')
  const pausedTick = await guest.evaluate('window.soloTick')
  await new Promise(resolve => setTimeout(resolve, 350))
  assert.equal(await guest.evaluate('window.soloTick'), pausedTick, 'solo stays paused after returning to an open layout editor')
  const pausedInputs = await guest.evaluate('window.soloInputs ?? 0')
  await guest.evaluate("document.querySelector('#layout-done').click(); document.querySelector('#close-panel').click(); document.querySelector('#continue').click(); true")
  await eventually(() => guest.evaluate(`(window.soloInputs ?? 0) > ${pausedInputs}`), 'input restarts after resuming')
  await eventually(() => guest.evaluate("document.querySelector('#back-home') !== null"), 'finish match with substituted artwork and explosion')
  const results = await guest.evaluate("({title:document.querySelector('#panel-title').textContent,ranks:[...document.querySelectorAll('.score-rank')].map(el=>el.textContent),names:[...document.querySelectorAll('.scores b')].map(el=>el.textContent)})")
  assert.equal(results.title, '比赛平局')
  assert.deepEqual(results.ranks, ['第 1 名', '第 1 名'])
  assert.ok(results.names.includes('AI 1'))
  await eventually(() => guest.evaluate('window.playedExplosion'), 'play the replacement explosion audio on elimination')
  await eventually(() => guest.evaluate("window.testScreenLocks.at(-1)?.released"), 'finishing the match releases the screen lock')
  await guest.send('Page.reload')
  const reloadedLeft = await eventually(() => guest.evaluate("parseFloat(document.querySelector('.touch-rear')?.style.left)"), 'saved layout reloaded')
  assert.ok(Math.abs(reloadedLeft - savedLeft) < .01, 'the moved button is restored after reload')
  await send('Page.bringToFront')
  await send('Network.enable')
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  await send('Page.reload')
  await eventually(() => evaluate("document.querySelector('#runtime')?.textContent.includes('准备就绪')"), 'offline reopen')
  await evaluate("document.querySelector('#solo').click(); document.querySelector('#match-form').requestSubmit(); true")
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'w', code: 'KeyW', windowsVirtualKeyCode: 87 })
  try {
    await eventually(() => evaluate("!document.querySelector('#hud')?.hidden && Number(document.querySelector('#speed').textContent)>0"), 'offline solo')
  } catch (error) {
    console.error('Offline state', await evaluate("JSON.stringify({toast:document.querySelector('#toast')?.textContent,status:document.querySelector('#status')?.textContent,hud:document.querySelector('#hud')?.hidden,visibility:document.visibilityState,cache:navigator.serviceWorker.controller?.scriptURL})"), errors)
    throw error
  }
  assert.deepEqual(errors, [])
  assert.deepEqual(guest.errors, [])
  console.log('Browser smoke passed: rendering, solo, cameras, LAN without WAN, touch, simulated gamepad and gyroscope, offline.')
  }
} finally {
  const exited = browser.exitCode === null ? once(browser, 'exit') : Promise.resolve()
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ id: 0, method: 'Browser.close' }))
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 900))])
  }
  socket?.close()
  secondSocket?.close()
  closedProxy.close()
  browser.kill()
  host?.kill()
  if (config.tls) await rm(config.tls.key, { force: true })
  if ((!duration || process.env.DEADLINE_SCREENSHOTS) && dirname(resolve(profile)) === resolve(tmpdir())
      && basename(profile).startsWith('deadline-chrome-')) {
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 2000))])
    await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }).catch(console.warn)
  }
}

