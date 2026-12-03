import './style.css'
import { DEFAULT_RULES, DEFAULT_SOLO, DEVICE_BENCHMARK_RULES, RULE_LIMITS, COLORS, POWERTRAIN, QUALITY, SKILL_BALL, SNAPSHOT_HZ, TICK_HZ, readRules } from './config/defaults.ts'
import { startPowertrain } from './shared/powertrain.ts'
import type { Rules } from './config/defaults.ts'
import { ARENAS, arenaById } from './shared/maps.ts'
import type { Arena } from './shared/maps.ts'
import { clamp, drive, mix } from './shared/physics.ts'
import { NEUTRAL } from './shared/protocol.ts'
import type { Driver, Elimination, Frame, Input, Lobby, Rider, StartData, Trail } from './shared/protocol.ts'
import { Controls, autoGraphics, defaults, getPad, listPads, padDeviceKey, padLabel, pressedPadCodes, readPreferences, savePreferences, touchDevice } from './client/input.ts'
import type { Action, MenuAction, Preferences, TouchAction } from './client/input.ts'
import { MenuPad } from './client/menuPad.ts'
import { View } from './client/render.ts'
import type { RenderTiming } from './client/render.ts'
import { loadArt } from './client/art.ts'
import { Audio } from './client/audio.ts'
import { Connection } from './client/network.ts'
import { MatchWakeLock } from './client/wakeLock.ts'
import { arenaPreview, colorPicker, escape, lobbyForm, selected, settings } from './client/templates.ts'

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const localRoomServer = import.meta.env.MODE !== 'cloudflare'
$('app').innerHTML = `
  <canvas id="world" aria-label="3D 竞技场"></canvas>
  <main id="home">
    <header class="mast"><span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i></span><span class="mast-side"><i></i> 光墙竞技</span></header>
    <section class="hero">
      <div class="hero-copy">
        <h1>DEADLINE<span>.</span></h1>
        <nav aria-label="游戏模式">
          <button id="solo" class="menu primary"><span>单机对战<small>与 AI 车手较量</small></span><b aria-hidden="true">↗</b></button>
          <button id="lan" class="menu secondary"><span>局域网联机<small>创建房间或加入好友</small></span><b aria-hidden="true">↗</b></button>
          <button id="settings" class="menu quiet"><span>设置</span><b aria-hidden="true">＋</b></button>
        </nav>
      </div>
      <div class="scene-label"><div><small>子午环</small><b>VECTOR</b></div></div>
    </section>
    <footer class="foot"><span id="runtime">正在加载赛场…</span><span id="homekeys"><kbd>W A S D</kbd> 驾驶 <kbd>V</kbd> 视角 <kbd>C</kbd> 回头 <kbd>Esc</kbd> 暂停 · 点击赛场后用鼠标环视</span></footer>
  </main>
  <div id="hud" hidden aria-label="比赛状态">
    <div class="race-top"><div class="race-data"><b id="race-map"></b><small id="round"></small></div><div id="teams"></div>
    <button id="pause" class="icon-button" type="button" aria-label="比赛菜单">Ⅱ</button></div>
    <div id="notices"><div id="race-status" hidden></div><div id="out" hidden></div></div>
    <div id="feed" aria-live="polite"></div>
    <canvas id="radar" width="168" height="168" aria-label="俯视小地图"></canvas>
    <div class="vehicle"><small id="vehicle-label">当前速度</small><div class="speed-readout"><strong id="speed">000</strong><span>KM/H</span>
      <div id="engine-readout"><b id="gear">D1</b></div></div>
      <span id="rpm">1500 RPM</span>
      <div class="meter"><i id="rpm-bar"></i></div><div id="skill-status" hidden><b></b><span></span></div></div>
    <div class="telemetry"><span id="stats"></span><button id="report" type="button" title="下载性能记录">性能记录</button><button id="screen-awake" type="button" hidden aria-pressed="false">保持亮屏</button></div>
  </div>
  <div id="touch" hidden></div>
  <div id="layout-bar" hidden><b>拖动按钮调整位置</b><button type="button" id="layout-reset" class="secondary">恢复布局</button><button type="button" id="layout-done" class="primary">完成</button></div>
  <dialog id="panel"><div class="panel-top"><h2 id="panel-title"></h2><button id="close-panel" class="icon-button" type="button" aria-label="关闭">×</button></div>
  <div id="panel-content"></div><p id="status" role="status" hidden></p></dialog>
  <div id="toast" role="status" hidden></div>
`
let canvas = $<HTMLCanvasElement>('world')
let lookYaw = 0
let lookPitch = 0
let mouseDrag: { id: number; x: number; y: number } | undefined
function resetMouseLook() {
  mouseDrag = undefined
  lookYaw = lookPitch = 0
  canvas.dataset.lookYaw = '0'
  if (document.pointerLockElement === canvas) document.exitPointerLock()
}
const dialog = $<HTMLDialogElement>('panel')
const preferences = readPreferences()
if (preferences.preset === 'auto') Object.assign(preferences.graphics, autoGraphics())
const save = () => savePreferences(preferences)
const controls = new Controls(preferences, $('touch'), save, () => noteDrivingInput('touch'))
const menuPad = new MenuPad()
const awakeButton = $<HTMLButtonElement>('screen-awake')
awakeButton.hidden = !touchDevice()
const wakeLock = new MatchWakeLock(state => {
  awakeButton.dataset.state = state
  awakeButton.setAttribute('aria-pressed', String(state === 'held'))
  awakeButton.textContent = state === 'held' ? '常亮中' : state === 'unavailable' ? '亮屏需 HTTPS' : '保持亮屏'
})
awakeButton.onclick = () => {
  if (awakeButton.dataset.state === 'unavailable') {
    toast('此地址无法自动保持亮屏。可在系统设置延长锁屏时间，或使用受信任的 HTTPS 入口。')
  } else wakeLock.toggle()
}
let view: View | undefined
let audio: Audio | undefined
let worker: Worker | undefined
let mode: 'menu' | 'solo' | 'local' = 'menu'
let arena = ARENAS[0]
let rules: Rules = { ...DEFAULT_RULES }
let minimumSpeed = rules.minimumSpeed / 3.6
let lanUrls: string[] = []
let selectedInvite = ''
let lobby: Lobby | undefined
let player = 'me'
let frame: Frame | undefined
const renderFrames: Frame[] = []
const pendingTrails: Trail[] = []
let remoteRenderTick: number | undefined
let received = 0
let cameraRider: string | undefined
let inputQueue: Input[] = []
let predicted: Rider | undefined
let predictionAhead: Rider | undefined
let lastDrivingInput: Input | undefined
let predictionAt = 0
let pendingAbility = 0
let correction = { x: 0, y: 0, z: 0, yaw: 0 }
let tailMarker = 0
let peakTails = 0
let observedRingStage = 0
let seenEventId = 0
let lastHud = 0
let openTab: 'graphics' | 'input' | 'touch' = 'graphics'
let settingsBack = false
let binding = false
let resultShown = false
let frameTimes: number[] = []
const reportWindowMs = 60_000
let frameWindows: { startSec: number; firstSample: number }[] = []
let callbackCount = 0
let callbackSumMs = 0
let framesSkippedByCap = 0
let snapshotCount = 0
let snapshotSumMs = 0
let renderCpu: number[] = []
let renderStages: RenderTiming[] = []
let rtts: number[] = []
type InputSource = 'keyboard' | 'touch'
type InputTiming = { total: number; toPrediction: number; toRender: number }
let inputSamples: Record<InputSource, InputTiming[]> = { keyboard: [], touch: [] }
let waitingInput: { at: number; sequence: number; source: InputSource; predictedAt?: number } | undefined
let statsStarted = 0
let toastTimer = 0
let currentPanel = ''
let renderReady: Promise<View>
let pendingStart: { latest: Frame; trails: Frame['trails']; events: Frame['events'] } | undefined

function toast(message: string) {
  const node = $('toast')
  node.textContent = message
  node.hidden = false
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => { node.hidden = true }, 4000)
}
function status(text: string) {
  if (!dialog.open) { if (text !== '已连接') toast(text); return }
  $('status').textContent = text
  $('status').hidden = text === ''
}
function panel(title: string, html: string, kind: string) {
  resetMouseLook()
  currentPanel = kind
  $('panel-title').textContent = title
  $('panel-content').innerHTML = html
  $('status').hidden = true
  if (!dialog.open) dialog.showModal()
  controls.clear()
  controls.releaseGamepad()
  controls.enabled = false
  syncRacingActivity()
}
function hidePanel() {
  cancelBind()
  controls.releaseGamepad()
  dialog.close()
  currentPanel = ''
  updateTouch()
  syncRacingActivity()
}
function soloPaused() { return document.hidden || dialog.open || controls.editing }
function syncRacingActivity() {
  worker?.postMessage({ kind: 'pause', paused: soloPaused() })
  syncInputTimer()
}
function setTouchLayout(editing: boolean) {
  controls.clear()
  controls.editing = editing
  controls.build()
  $('layout-bar').hidden = !editing
  updateTouch()
}
function updateTouch() {
  controls.enabled = mode !== 'menu' && !dialog.open && !controls.editing
  $('touch').hidden = !controls.editing && !(mode !== 'menu' && touchDevice() && !dialog.open)
}
function readForm(form: HTMLFormElement) {
  const fields = new FormData(form)
  const overrides: Record<string, unknown> = { friendlyFire: fields.has('rule-friendlyFire'), shrinking: fields.has('rule-shrinking') }
  for (const key of Object.keys(RULE_LIMITS)) overrides[key] = Number(fields.get('rule-' + key))
  return { arena: String(fields.get('arena')), rules: readRules(overrides),
    bots: Number(fields.get('bots')), difficulty: Number(fields.get('difficulty')), grouped: fields.has('grouped') }
}
function connectColorPicker(onChange: (color: number) => void) {
  const picker = $<HTMLSelectElement>('driver-color')
  if (!picker) return
  picker.oninput = () => $('driver-color-preview').style.setProperty('--driver-color', COLORS[Number(picker.value)])
  picker.onchange = () => onChange(Number(picker.value))
}
function connectArenaPreview(initial: string) {
  const diagram = $<HTMLCanvasElement>('arena-preview')
  const select = dialog.querySelector<HTMLSelectElement>('select[name=arena]')
  const update = () => {
    const map = arenaById(select?.value ?? initial)
    $('arena-description').textContent = `${map.description} · ${map.half * 2} × ${map.half * 2} 米`
    diagram.setAttribute('aria-label', `${map.name}俯视图，${map.obstacles.length} 处障碍、${map.ramps.length} 条坡道`)
    const ctx = diagram.getContext('2d')
    if (!ctx) return
    const size = diagram.width, inset = 10, span = size - inset * 2
    ctx.fillStyle = '#0a1826'
    ctx.fillRect(0, 0, size, size)
    ctx.strokeStyle = '#1e374a'
    ctx.beginPath()
    for (let i = 1; i < 8; i++) {
      const p = inset + i * span / 8
      ctx.moveTo(p, inset); ctx.lineTo(p, size - inset)
      ctx.moveTo(inset, p); ctx.lineTo(size - inset, p)
    }
    ctx.stroke()
    ctx.strokeStyle = '#557f96'
    ctx.strokeRect(inset, inset, span, span)
    drawArenaFeatures(ctx, map, size / 2, span / (map.half * 2))
  }
  if (select) select.oninput = update
  update()
}
function offerBenchmarkPreset(form: HTMLFormElement) {
  if (new URLSearchParams(location.search).get('benchmark') !== '15m') return
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'secondary'
  button.textContent = '填入 15 分钟验收配置'
  button.onclick = () => {
    const humanCount = currentPanel === 'room' ? lobby?.players.length ?? 1 : 1
    const fields = form.elements
    const values = { arena: DEFAULT_SOLO.arena, bots: 8 - humanCount, difficulty: DEFAULT_SOLO.difficulty }
    for (const [name, value] of Object.entries(values)) {
      const field = fields.namedItem(name) as HTMLInputElement | HTMLSelectElement
      field.value = String(value)
    }
    const grouped = fields.namedItem('grouped') as HTMLInputElement | null
    if (grouped) grouped.checked = false
    for (const [name, value] of Object.entries({ ...DEFAULT_RULES, ...DEVICE_BENCHMARK_RULES })) {
      const field = fields.namedItem('rule-' + name) as HTMLInputElement
      if (typeof value === 'boolean') field.checked = value
      else field.value = String(value)
    }
    const details = form.querySelector('details')
    if (details) details.open = true
    form.querySelector('select[name=arena]')?.dispatchEvent(new Event('input', { bubbles: true }))
  }
  form.querySelector('.actions')?.prepend(button)
}
function setupSolo() {
  panel('单机对战', lobbyForm(DEFAULT_SOLO.arena, DEFAULT_RULES, DEFAULT_SOLO.bots, DEFAULT_SOLO.difficulty, false, '开始比赛', false, true, preferences.color), 'solo')
  connectArenaPreview(DEFAULT_SOLO.arena)
  connectColorPicker(color => { preferences.color = color; save() })
  const form = $<HTMLFormElement>('match-form')
  offerBenchmarkPreset(form)
  form.onsubmit = event => {
    event.preventDefault()
    const settings = readForm(event.currentTarget as HTMLFormElement)
    const color = Number($<HTMLSelectElement>('driver-color').value)
    const botColors = COLORS.map((_, i) => i).filter(i => i !== color)
    const drivers: Driver[] = [{ id: 'me', name: preferences.name, team: 0, color },
      ...Array.from({ length: settings.bots }, (_, i) => ({ id: 'bot-' + i, name: 'AI ' + (i + 1), team: i + 1, color: botColors[i], bot: settings.difficulty }))]
    void solo({ arena: settings.arena, rules: settings.rules, drivers })
  }
}
async function solo(start: StartData) {
  try {
    await renderReady
    void audio?.unlock().catch(console.warn)
    connection.close()
    lobby = undefined
    player = 'me'
    worker?.terminate()
    worker = new Worker(new URL('./client/solo.worker.ts', import.meta.url), { type: 'module' })
    worker.addEventListener('message', event => accept(event.data as Frame))
    worker.addEventListener('error', () => { home(); toast('单机模拟加载失败') })
    begin('solo', start.arena, start.rules)
    worker.postMessage({ kind: 'start', start })
    syncRacingActivity()
  } catch (error) { status((error as Error).message) }
}
function openPublishedLanes() {
  panel('局域网联机', `
    <p class="lan-intro">房主浏览器运行比赛。请连接同一网络，并保持房主页面在前台。</p>
    <label class="field"><span>车手昵称</span><input id="driver-name" maxlength="20" value="${escape(preferences.name)}"></label>
    <section class="room-segment"><h3>创建房间</h3><button id="create-room" class="primary" type="button">开房 <span aria-hidden="true">↗</span></button></section>
    <form id="join-form"><h3>加入房间</h3>
      <label class="field"><span>房间码或邀请链接</span><input id="room-code" required autocapitalize="off" spellcheck="false" value="${escape(new URLSearchParams(location.search).get('peer') ?? '')}"></label>
      <button class="secondary" type="submit">加入</button>
    </form>`, 'lan')
  const open = (kind: 'create' | 'join', code?: string) => {
    void audio?.unlock().catch(console.warn)
    preferences.name = $<HTMLInputElement>('driver-name').value.trim() || '车手'
    save()
    try { connection.openBrowser({ kind, code, name: preferences.name, color: preferences.color }) }
    catch (error) { status((error as Error).message) }
  }
  $('create-room').onclick = () => open('create')
  $<HTMLFormElement>('join-form').onsubmit = event => {
    event.preventDefault()
    const value = $<HTMLInputElement>('room-code').value.trim()
    let code = value
    try { code = new URL(value).searchParams.get('peer') ?? value } catch { /* room code */ }
    open('join', code)
  }
}
function openLanes() {
  if (!localRoomServer) { openPublishedLanes(); return }
  refreshInviteHosts()
  panel('局域网联机', `
    <label class="field"><span>车手昵称</span><input id="driver-name" type="text" maxlength="20" value="${escape(preferences.name)}"></label>
    <section class="room-segment"><h3>创建房间</h3><button id="create-room" class="primary" type="button">开房 <span aria-hidden="true">↗</span></button></section>
    <form id="join-form"><h3>加入房间</h3><div class="fields">
      <label class="field"><span>房间码</span><input id="room-code" required pattern="[0-9A-Fa-f]{6}" maxlength="6" autocapitalize="characters" value="${escape(new URLSearchParams(location.search).get('room') ?? '')}"></label>
      <label class="field"><span>房主地址</span><input id="room-address" type="url" placeholder="${escape(location.origin)}"></label>
    </div><button class="secondary" type="submit">加入</button></form>`, 'lan')
  const name = () => {
    preferences.name = $<HTMLInputElement>('driver-name').value.trim() || '车手'
    save()
    return preferences.name
  }
  $('create-room').onclick = () => {
    void audio?.unlock().catch(console.warn)
    connection.open({ kind: 'create', name: name(), color: preferences.color })
  }
  $<HTMLFormElement>('join-form').onsubmit = event => {
    event.preventDefault()
    void audio?.unlock().catch(console.warn)
    try { connection.open({ kind: 'join', code: $<HTMLInputElement>('room-code').value.toUpperCase(), name: name(), color: preferences.color },
      $<HTMLInputElement>('room-address').value || location.origin) }
    catch (error) { status((error as Error).message) }
  }
}
function refreshInviteHosts() {
  void fetch('/api/server', { cache: 'no-store' }).then(async response => {
    if (!response.headers.get('content-type')?.includes('application/json')) return
    const json = await response.json()
    lanUrls = Array.isArray(json.lanUrls) ? json.lanUrls : []
    if (currentPanel === 'room' && lobby) fillInviteOptions(lobby.code)
  }).catch(() => {})
}
function fillInviteOptions(code: string) {
  const invite = $<HTMLSelectElement>('invite-link')
  const hosts = lanUrls.includes(location.origin) ? [location.origin, ...lanUrls] : [...lanUrls, location.origin]
  const links = connection.browserCode
    ? [new URL(import.meta.env.BASE_URL + '?peer=' + connection.browserCode, location.origin).href]
    : [...new Set(hosts)].map(host => new URL('/?room=' + code, host).href)
  invite.replaceChildren(...links.map(link => new Option(link, link)))
  if (links.includes(selectedInvite)) invite.value = selectedInvite
  drawInviteQr()
}
function drawInviteQr() {
  const invite = $<HTMLSelectElement>('invite-link')
  const qr = $<HTMLCanvasElement>('qr')
  void import('qrcode').then(module => module.toCanvas(qr, invite.value, { scale: 6, margin: 4 })).then(() => {
    qr.style.removeProperty('width')
    qr.style.removeProperty('height')
  }).catch(console.warn)
}
function showLobby() {
  if (!lobby) return
  const data = lobby
  const host = data.host === player
  const own = data.players.find(driver => driver.id === player)
  const focusedColor = document.activeElement?.id === 'driver-color'
  const previousForm = $<HTMLFormElement>('match-form')
  const savedForm = host && currentPanel === 'room' && previousForm?.dataset.room === data.code ? previousForm : undefined
  const focusedSetting = savedForm?.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined
  const scrollTop = dialog.scrollTop
  panel('房间 ' + (connection.browserCode?.toUpperCase() ?? data.code), `
    <div class="invite"><div><p>让同一网络的玩家打开邀请地址。</p><select id="invite-link" aria-label="邀请地址"></select>
    <button type="button" id="copy" class="secondary">复制链接</button></div><canvas id="qr" aria-label="扫描加入房间"></canvas></div>
    <div class="players">${data.players.map(p => `<div><i style="--team:${COLORS[p.color ?? p.team]}"></i><b>${escape(p.name)}</b>${p.id === data.host ? '<small>房主</small>' : ''}${data.grouped && (host || p.id === player) ?
      `<select data-player="${escape(p.id)}" aria-label="队伍">${COLORS.map((_, i) => `<option value="${i}" ${selected(i, p.team)}>队伍 ${i + 1}</option>`).join('')}</select>` : ''}</div>`).join('')}</div>
    ${own ? colorPicker(own.color ?? own.team, data.players.filter(p => p.id !== player).map(p => p.color ?? p.team)) : ''}
    ${host ? lobbyForm(data.arena, readRules(data.rules), data.bots, data.difficulty, data.grouped, '开始比赛', true, false)
      : `${arenaPreview(data.arena)}<p>等待房主开始比赛</p>`}`, 'room')
  if (savedForm) $<HTMLFormElement>('match-form').replaceWith(savedForm)
  connectArenaPreview(data.arena)
  const invite = $<HTMLSelectElement>('invite-link')
  connectColorPicker(color => { preferences.color = color; save(); connection.send({ kind: 'color', color }) })
  if (focusedColor) $('driver-color')?.focus()
  invite.onchange = () => { selectedInvite = invite.value; drawInviteQr() }
  fillInviteOptions(data.code)
  $('copy').onclick = async () => {
    try { await navigator.clipboard.writeText(invite.value); toast('已复制邀请链接') }
    catch { window.prompt('复制邀请链接', invite.value) }
  }
  $('panel-content').querySelectorAll<HTMLSelectElement>('[data-player]').forEach(select => {
    select.onchange = () => connection.send({ kind: 'team', id: select.dataset.player, team: Number(select.value) })
  })
  const form = $<HTMLFormElement>('match-form')
  if (form) {
    form.dataset.room = data.code
    if (!savedForm) offerBenchmarkPreset(form)
    const apply = () => connection.send({ kind: 'configure', ...readForm(form) })
    $('apply-room').onclick = () => { if (form.reportValidity()) apply() }
    form.onsubmit = event => { event.preventDefault(); connection.send({ kind: 'start', settings: readForm(form) }) }
  }
  if (savedForm) {
    focusedSetting?.focus({ preventScroll: true })
    dialog.scrollTop = scrollTop
  }
}
const connection = new Connection(message => {
  switch (message.kind) {
    case 'joined': player = message.id; lobby = message.lobby; if (!lobby!.active) showLobby(); break
    case 'lobby': {
      lobby = message.lobby
      if (!lobby!.active) {
        pendingStart = undefined
        if (mode !== 'menu') returnToLobby(); else showLobby()
      }
      break
    }
    case 'started': {
      const initial = message.frame as Frame
      const loading = pendingStart = { latest: initial, trails: initial.trails.slice(), events: initial.events.slice() }
      void renderReady.then(() => {
        if (pendingStart !== loading) return
        pendingStart = undefined
        const synchronized = { ...loading.latest, full: true, trails: loading.trails, events: loading.events }
        if (mode === 'local' && frame && synchronized.tick >= frame.tick) {
          predicted = undefined
          lastDrivingInput = undefined
          waitingInput = undefined
          inputQueue = []
          accept(synchronized, true)
        } else {
          begin('local', message.arena, message.rules)
          accept(synchronized)
        }
      }).catch(error => {
        if (pendingStart === loading) pendingStart = undefined
        status(error.message)
      })
      break
    }
    case 'frame': {
      const next = message.frame as Frame
      if (pendingStart) {
        pendingStart.latest = next
        for (const trail of next.trails) pendingStart.trails.push(trail)
        for (const event of next.events) {
          if (event.id > (pendingStart.events.at(-1)?.id ?? 0)) pendingStart.events.push(event)
        }
      } else if (mode === 'local') accept(next)
      break
    }
    case 'error': status(message.message); break
    case 'expired':
      if (mode === 'local' || lobby) home()
      toast(message.message)
      break
  }
}, status, latency => {
  if (mode === 'local' && rtts.length < 5000) rtts.push(latency)
})

function begin(next: 'solo' | 'local', arenaId: string, settings: Rules) {
  mode = next
  arena = arenaById(arenaId)
  rules = readRules(settings)
  minimumSpeed = rules.minimumSpeed / 3.6
  view?.arenaScene(arena)
  frame = undefined
  renderFrames.length = 0
  pendingTrails.length = 0
  remoteRenderTick = undefined
  cameraRider = undefined
  predicted = undefined
  predictionAhead = lastDrivingInput = undefined
  predictionAt = 0
  pendingAbility = 0
  inputQueue = []
  seenEventId = 0
  frameTimes = []
  frameWindows = []
  callbackCount = callbackSumMs = framesSkippedByCap = 0
  snapshotCount = snapshotSumMs = 0
  renderCpu = []
  renderStages = []
  rtts = []
  inputSamples = { keyboard: [], touch: [] }
  waitingInput = undefined
  statsStarted = performance.now()
  tailMarker = 0
  peakTails = observedRingStage = 0
  controls.seq = 0
  resultShown = false
  $('home').hidden = true
  $('hud').hidden = false
  wakeLock.setActive(true)
  $('race-map').textContent = arena.name
  $('feed').textContent = ''
  $('teams').replaceChildren()
  hidePanel()
  void audio?.unlock().catch(console.warn)
}

const feedIcons = {
  trail: 'M3 16 8 5h8l5 11H3Zm5-3h8M10 9h4',
  outside: 'M11 4H6v12h5m1-6h10m-4-4 4 4-4 4',
  stall: 'M13 2 6 11h5l-1 7 8-10h-5l1-6Z',
  disconnect: 'M5 5l14 10m0-10L5 15',
  wings: 'M12 8C9 4 5 4 1 3l3 6 4 3 4 4 4-4 4-3 3-6c-4 1-8 1-11 5Zm-8 1 5 1m11-1-5 1',
}
const feedReasons = { trail: '撞上光墙', outside: '出圈淘汰', stall: '低速自毁', disconnect: '离开比赛' }
function showElimination(event: Elimination, riders: Rider[]) {
  const victim = riders.find(rider => rider.id === event.victim)
  const killer = riders.find(rider => rider.id === event.killer)
  const victimName = victim?.name ?? '车手'
  const entry = document.createElement('div')
  entry.className = 'feed-entry'
  const addName = (name: string, team: number) => {
    const label = document.createElement('b')
    label.textContent = name
    label.style.color = COLORS[team % COLORS.length]
    entry.append(label)
  }
  const addIcon = (name: keyof typeof feedIcons) => {
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    icon.setAttribute('viewBox', '0 0 24 20')
    icon.setAttribute('aria-hidden', 'true')
    icon.classList.add('feed-icon', 'feed-icon-' + name)
    const path = document.createElementNS(icon.namespaceURI, 'path')
    path.setAttribute('d', feedIcons[name])
    icon.append(path)
    entry.append(icon)
  }
  if (killer) addName(killer.name, killer.color ?? killer.team)
  addIcon(event.reason)
  if (event.airborne) addIcon('wings')
  addName(victimName, event.color ?? victim?.color ?? event.team)
  entry.setAttribute('aria-label', killer ? `${killer.name} ${event.airborne ? '用空中光墙' : ''}击败 ${victimName}` : `${victimName} ${feedReasons[event.reason]}`)
  const feed = $('feed')
  feed.prepend(entry)
  while (feed.childElementCount > 3) feed.lastChild?.remove()
  window.setTimeout(() => entry.remove(), 4000)
}

function accept(next: Frame, joining = false) {
  if (frame && next.tick < frame.tick && !joining) return
  if (!document.hidden) {
    const wasCounting = frame?.phase === 'countdown' && frame.round === next.round
    if (next.phase === 'countdown' && next.phaseLeft > 0 && (!wasCounting || Math.ceil(next.phaseLeft) !== Math.ceil(frame!.phaseLeft))) {
      audio?.countdown(false, preferences.volume)
    } else if (wasCounting && next.phase === 'playing') audio?.countdown(true, preferences.volume)
  }
  if (frame && next.round !== frame.round) {
    predicted = undefined
    inputQueue = []
    pendingAbility = 0
  }
  const previousSkill = frame?.riders.find(r => r.id === player)?.skill?.held
  if (joining || next.round !== frame?.round || next.phase !== frame.phase) {
    renderFrames.length = 0
    remoteRenderTick = undefined
  }
  if (renderFrames.at(-1)?.tick !== next.tick) renderFrames.push(next)
  if (renderFrames.length > Math.max(8, Math.ceil(SNAPSHOT_HZ * .15))) renderFrames.shift()
  const arrivedAt = performance.now()
  const snapshotInterval = arrivedAt - received
  if (!joining && !document.hidden && frame?.phase === 'playing' && next.phase === 'playing'
      && next.tick > frame.tick && snapshotInterval > 0 && snapshotInterval < 1000) {
    snapshotCount++
    snapshotSumMs += snapshotInterval
  }
  const phaseChanged = frame?.phase !== next.phase
  frame = next
  received = arrivedAt
  if (next.full) pendingTrails.length = 0
  view?.trailUpdate([], next.removedThrough, next.full, next.removedOwners)
  for (const trail of next.trails) pendingTrails.push(trail)
  if (document.hidden) presentTrails(next.tick - presentationDelay())
  tailMarker = Math.max(tailMarker, next.trailCursor ?? next.trails.at(-1)?.id ?? 0)
  peakTails = Math.max(peakTails, next.activeTrails ?? tailMarker - next.removedThrough)
  observedRingStage = Math.max(observedRingStage, next.ringStage)
  const self = next.riders.find(r => r.id === player)
  if (self) {
    if (!self.alive || (self.skill?.usedSeq ?? 0) >= pendingAbility) pendingAbility = 0
    if (!joining && !document.hidden && self.skill?.held && self.skill.held !== previousSkill) {
      audio?.skillPickup(preferences.volume)
    }
    controls.seq = Math.max(controls.seq, self.ack)
    inputQueue = inputQueue.filter(input => input.seq > self.ack)
    if ((next.phase === 'playing' || next.phase === 'break') && self.alive) {
      const reconciled = inputQueue.reduce(driveLocally, self)
      const ahead = lastDrivingInput ? driveLocally(reconciled, lastDrivingInput) : reconciled
      if (!joining && predicted && predicted.protectedUntil === self.protectedUntil) {
        // Compare both paths at the same sub-tick position when an authority packet arrives.
        const before = samplePrediction(predicted, predictionAhead, arrivedAt)
        const after = samplePrediction(reconciled, ahead, arrivedAt)
        const x = before.x + correction.x - after.x
        const y = before.y + correction.y - after.y
        const z = before.z + correction.z - after.z
        const yaw = before.yaw + correction.yaw - after.yaw
        correction = Math.hypot(x, y, z) < 5
          ? { x, y, z, yaw: Math.atan2(Math.sin(yaw), Math.cos(yaw)) }
          : { x: 0, y: 0, z: 0, yaw: 0 }
      } else {
        correction = { x: 0, y: 0, z: 0, yaw: 0 }
        predictionAt = received
      }
      predicted = reconciled
      predictionAhead = ahead
    } else {
      predicted = undefined
      waitingInput = undefined
    }
  }
  for (const event of next.events) {
    if (event.id <= seenEventId) continue
    seenEventId = event.id
    if (joining || next.tick - event.tick > TICK_HZ * 2) continue
    showElimination(event, next.riders)
    if (event.reason !== 'disconnect') {
      view?.explode(event, event.victim === player)
      audio?.explode(event.victim === player)
    }
  }
  if (next.phase === 'finished' && !resultShown) result()
  if (phaseChanged) syncInputTimer()
}
function teardown() {
  resetMouseLook()
  pendingStart = undefined
  mode = 'menu'
  wakeLock.setActive(false)
  worker?.terminate()
  worker = undefined
  frame = undefined
  renderFrames.length = 0
  pendingTrails.length = 0
  remoteRenderTick = undefined
  if (controls.editing) setTouchLayout(false)
  else controls.clear()
  $('home').hidden = false
  $('hud').hidden = true
  view?.arenaScene(ARENAS[0])
  audio?.ride(undefined, false, preferences.volume)
  updateTouch()
  syncInputTimer()
}
function home() {
  connection.close()
  lobby = undefined
  teardown()
  hidePanel()
}
function returnToLobby() { teardown(); showLobby() }
function pause() {
  if (mode === 'menu') return
  panel(mode === 'solo' ? '比赛暂停' : '比赛菜单', `<div class="actions">
    <button id="continue" type="button" class="primary">继续比赛</button><button id="race-config" type="button" class="secondary">设置</button>
    <button id="quit" type="button" class="quiet">离开比赛</button></div>`, 'pause')
  updateTouch()
  $('continue').onclick = hidePanel
  $('race-config').onclick = () => { settingsBack = true; showSettings() }
  $('quit').onclick = home
}
function togglePause() {
  if (currentPanel === 'pause') hidePanel()
  else if (mode !== 'menu' && !dialog.open && !controls.editing) pause()
}
function teamLabel(team: number, riders: Rider[]) {
  return (!lobby?.grouped && riders.find(rider => rider.team === team)?.name) || '队伍 ' + (team + 1)
}
function result() {
  resultShown = true
  if (controls.editing) setTouchLayout(false)
  wakeLock.setActive(false)
  if (!frame) return
  const scores = Object.entries(frame.scores).sort((a, b) => b[1] - a[1])
  const leaders = scores.filter(([, points]) => points === scores[0]?.[1])
  const riders = frame.riders
  const title = leaders.length === 1 ? teamLabel(Number(leaders[0][0]), riders) + ' 获胜' : '比赛平局'
  let rank = 0
  panel(title, `<div class="scores">${scores.map(([team, points], index) => {
    if (points !== scores[index - 1]?.[1]) rank = index + 1
    const color = lobby?.grouped ? Number(team) : riders.find(rider => rider.team === Number(team))?.color ?? Number(team)
    return `<p><small class="score-rank">第 ${rank} 名</small><b style="color:${COLORS[color]}">${escape(teamLabel(Number(team), riders))}</b><span>${points} 胜</span></p>`
  }).join('')}</div>
    <div class="actions">${mode === 'local' && lobby?.host === player ? '<button id="rematch" type="button" class="secondary">返回房间</button>' : ''}
    <button id="result-report" type="button" class="secondary">下载性能记录</button><button id="back-home" type="button" class="primary">返回主菜单</button></div>`, 'result')
  updateTouch()
  $('back-home').onclick = home
  $('result-report').onclick = downloadReport
  if ($('rematch')) $('rematch').onclick = () => connection.send({ kind: 'reset' })
}
function cancelBind() { binding = false; controls.capture = undefined }
function refreshPadOptions() {
  const select = $<HTMLSelectElement>('pad-device')
  if (!select) return
  const pads = listPads()
  const active = getPad(preferences.padDevice)
  const signature = JSON.stringify([preferences.padDevice, ...pads.map(padDeviceKey)])
  if (select.dataset.devices !== signature) {
    select.dataset.devices = signature
    select.replaceChildren(new Option('自动选择', ''))
    if (preferences.padDevice && !active) select.add(new Option('已选手柄未连接', preferences.padDevice))
    for (const pad of pads) select.add(new Option(`${pad.index + 1}. ${pad.id}`, padDeviceKey(pad)))
    select.value = preferences.padDevice && active ? padDeviceKey(active) : preferences.padDevice
  }
  const details = $('pad-details')
  const text = active ? `${active.buttons.length} 个按钮 · ${active.axes.length} 个轴 · ${active.mapping === 'standard' ? '标准映射' : '原始映射'}`
    : window.isSecureContext ? '请连接手柄并按任意键' : '手柄需要 HTTPS 或 localhost'
  if (details.textContent !== text) details.textContent = text
}
function showSettings() {
  cancelBind()
  panel('设置', settings(preferences, openTab), 'settings')
  updateTouch()
  $('panel-content').querySelectorAll<HTMLButtonElement>('[data-tab]').forEach(button => {
    button.onclick = () => { openTab = button.dataset.tab as typeof openTab; showSettings() }
  })
  const form = $<HTMLFormElement>('preferences')
  refreshPadOptions()
  form.oninput = event => {
    const field = event.target as HTMLInputElement | HTMLSelectElement
    if (!field.name || !field.validity.valid) return
    const name = field.name
    const bool = () => (field as HTMLInputElement).checked
    const number = () => Number(field.value)
    const output = field.parentElement?.querySelector('output')
    if (output) output.textContent = field.value
    if (name === 'preset') {
      const next = preferences.preset = field.value as Preferences['preset']
      if (next !== 'custom') Object.assign(preferences.graphics, next === 'auto' ? autoGraphics() : QUALITY[next])
      preferences.graphics.dynamic = next === 'auto' || (next === 'custom' && preferences.graphics.dynamic)
      showSettings()
    } else if (name === 'fps-preset') {
      $('fps-custom').hidden = field.value !== 'custom'
      if (field.value !== 'custom') preferences.graphics.fps = number()
      else {
        const input = form.elements.namedItem('fps') as HTMLInputElement
        input.value = String(preferences.graphics.fps || 60)
        preferences.graphics.fps = Number(input.value)
        input.focus()
      }
    } else if (name === 'padDevice') {
      preferences.padDevice = field.value
      controls.releaseGamepad()
      refreshPadOptions()
    } else if (name === 'backend') preferences.graphics.backend = field.value as Preferences['graphics']['backend']
    else if (name === 'fps' || name === 'scale' || name === 'fov') {
      if (field.value === '') return
      preferences.graphics[name] = number()
      if (name === 'scale') markCustom()
    } else if (name === 'bloom' || name === 'shadows' || name === 'particles' || name === 'dynamic' || name === 'shake' || name === 'speedFx') {
      preferences.graphics[name] = bool()
      if (['bloom', 'shadows', 'particles', 'dynamic'].includes(name)) markCustom()
    } else if (name === 'auto') preferences.auto = bool()
    else if (name === 'volume' || name === 'deadzone' || name === 'opacity' || name === 'gyroSensitivity' || name === 'gyroDeadzone' || name === 'dragSensitivity') preferences[name] = number()
    else if (name === 'touchMode') preferences.touchMode = field.value as Preferences['touchMode']
    else if (name.startsWith('size-')) preferences.positions[name.slice(5) as TouchAction].size = number()
    save()
    if (openTab === 'graphics') view?.apply(preferences.graphics)
    if (openTab === 'touch') controls.build()
  }
  function markCustom() {
    preferences.preset = 'custom'
    const preset = form.elements.namedItem('preset') as HTMLSelectElement | null
    if (preset) preset.value = 'custom'
  }
  $('panel-content').querySelectorAll<HTMLButtonElement>('[data-bind]').forEach(button => {
    button.onclick = () => {
      cancelBind()
      const [device, action] = button.dataset.bind!.split(':') as ['keys' | 'pad' | 'padMenu', string]
      binding = true
      status(device === 'keys' ? '按下要使用的键，Esc 或长按手柄返回键取消' : '按下手柄按钮或移动摇杆，Esc 或长按返回键取消')
      const commit = (code: string) => {
        const conflict = Object.entries(preferences[device]).find(([key, value]) =>
          key !== action && (typeof value === 'string' ? value === code : value.includes(code)))
        const reserved = (device === 'pad' && code === preferences.padMenu.pause)
          || (device === 'padMenu' && action === 'pause' && Object.values(preferences.pad).includes(code))
        if (conflict || reserved) { status('此键已有绑定，请换一个键'); return }
        if (device === 'keys') preferences.keys[action as Action] = [code]
        else if (device === 'pad') preferences.pad[action as Action] = code
        else preferences.padMenu[action as MenuAction] = code
        save()
        showSettings()
      }
      controls.capture = event => {
        if (event.code === 'Escape') { cancelBind(); status('已取消改键'); return }
        if (device === 'keys' && !event.repeat) commit(event.code)
      }
      const held = new Set(pressedPadCodes(preferences.padDevice))
      const backCode = preferences.padMenu.back
      let backPressedAt: number | undefined
      const poll = (now: number) => {
        if (!binding) return
        if (document.activeElement !== button) { cancelBind(); return }
        const pressed = pressedPadCodes(preferences.padDevice)
        for (const value of held) if (!pressed.includes(value)) held.delete(value)
        if (backPressedAt !== undefined) {
          if (!pressed.includes(backCode)) {
            backPressedAt = undefined
            if (device !== 'keys') commit(backCode)
          } else if (now - backPressedAt >= 650) { cancelBind(); status('已取消改键'); return }
        } else {
          const next = pressed.find(value => !held.has(value) && (device !== 'keys' || value === backCode))
          if (next) {
            held.add(next)
            if (next === backCode) backPressedAt = now
            else commit(next)
          }
        }
        if (binding) requestAnimationFrame(poll)
      }
      button.focus()
      requestAnimationFrame(poll)
    }
  })
  if ($('reset-bindings')) $('reset-bindings').onclick = () => {
    const { keys, pad, padMenu } = defaults()
    Object.assign(preferences, { keys, pad, padMenu })
    save(); showSettings()
  }
  if ($('gyro')) $('gyro').onclick = async () => {
    try {
      await controls.enableGyro()
      preferences.touchMode = 'gyro'
      save()
      controls.build()
      showSettings()
      status('已启用陀螺仪。将设备保持在自然握持角度即可校准')
    } catch (error) {
      if (preferences.touchMode === 'gyro') {
        preferences.touchMode = 'joystick'
        save()
        controls.build()
        showSettings()
      }
      status((error as Error).message)
    }
  }
  if ($('layout')) $('layout').onclick = () => {
    setTouchLayout(true)
    hidePanel()
  }
}
function closePanel() {
  if (currentPanel === 'room' || currentPanel === 'result') { home(); return }
  if (currentPanel === 'settings' && settingsBack) { settingsBack = false; pause(); return }
  hidePanel()
}

function blended(a: Rider, b: Rider, t: number) {
  const yaw = Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw))
  const motor = b.powertrain
  return { ...b, x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), z: mix(a.z, b.z, t),
    yaw: a.yaw + yaw * t, speed: mix(a.speed, b.speed, t),
    vy: mix(a.vy, b.vy, t), grounded: t < 1 ? a.grounded : b.grounded,
    powertrain: motor && a.powertrain ? { ...motor, rpm: mix(a.powertrain.rpm, motor.rpm, t) } : motor }
}
function samplePrediction(pose: Rider, ahead: Rider | undefined, now: number) {
  return ahead && !dialog.open ? blended(pose, ahead, clamp((now - predictionAt) / inputPeriod, 0, 1)) : pose
}
function drawArenaFeatures(ctx: CanvasRenderingContext2D, map: Arena, center: number, scale: number) {
  ctx.fillStyle = '#4d6475'
  for (const o of map.obstacles) ctx.fillRect(center + (o.x - o.w / 2) * scale, center - (o.z + o.d / 2) * scale, o.w * scale, o.d * scale)
  ctx.fillStyle = '#386c74'
  ctx.strokeStyle = '#83dee6'
  for (const ramp of map.ramps) {
    const x = center + ramp.x * scale, y = center - ramp.z * scale
    const halfWidth = ramp.w * scale / 2, halfDepth = ramp.d * scale / 2
    ctx.fillRect(x - halfWidth, y - halfDepth, halfWidth * 2, halfDepth * 2)
    ctx.beginPath()
    ctx.moveTo(x - halfWidth * .60, y + ramp.direction * halfDepth * .26)
    ctx.lineTo(x, y - ramp.direction * halfDepth * .35)
    ctx.lineTo(x + halfWidth * .60, y + ramp.direction * halfDepth * .26)
    ctx.stroke()
  }
}
function radar(riders: Rider[], target: Rider | undefined) {
  const ctx = $<HTMLCanvasElement>('radar').getContext('2d')
  if (!ctx || !frame) return
  const size = 168, center = size / 2, scale = (size - 16) / (arena.half * 2)
  ctx.clearRect(0, 0, size, size)
  ctx.fillStyle = 'rgba(6,15,27,.82)'
  ctx.fillRect(0, 0, size, size)
  ctx.strokeStyle = '#396477'
  ctx.strokeRect(8, 8, 152, 152)
  ctx.save()
  ctx.beginPath(); ctx.rect(8, 8, 152, 152); ctx.clip()
  drawArenaFeatures(ctx, arena, center, scale)
  if (frame.ring < arena.ring) {
    const x = center + arena.center.x * scale, y = center - arena.center.z * scale
    const radius = frame.ring * scale
    ctx.fillStyle = '#244d9280'
    ctx.beginPath()
    ctx.rect(8, 8, 152, 152)
    if (radius > 0) {
      ctx.moveTo(x + radius, y)
      ctx.arc(x, y, radius, 0, Math.PI * 2)
    }
    ctx.fill('evenodd')
    if (radius > 0) {
      ctx.beginPath()
      ctx.strokeStyle = '#a0c7ff'
      ctx.arc(x, y, radius, 0, Math.PI * 2)
      ctx.stroke()
    }
  }
  for (const r of riders) {
    if (!r.alive || r.id === target?.id) continue
    ctx.fillStyle = COLORS[r.color ?? r.team]
    ctx.beginPath()
    ctx.arc(center + r.x * scale, center - r.z * scale, 2.5, 0, Math.PI * 2)
    ctx.fill()
  }
  if (target?.alive) {
    ctx.translate(center + target.x * scale, center - target.z * scale)
    ctx.rotate(target.yaw)
    ctx.beginPath()
    ctx.moveTo(0, -7)
    ctx.lineTo(4.5, 4.5)
    ctx.lineTo(0, 2.5)
    ctx.lineTo(-4.5, 4.5)
    ctx.closePath()
    ctx.lineWidth = 1.5
    ctx.strokeStyle = '#08131e'
    ctx.fillStyle = COLORS[target.color ?? target.team]
    ctx.stroke()
    ctx.fill()
  }
  ctx.restore()
}
function renderHud(now: number, target: Rider | undefined, riders: Rider[]) {
  if (!frame || now - lastHud < 90) return
  lastHud = now
  const own = frame.riders.find(r => r.id === player)
  const suddenDeath = frame.phase === 'playing' && frame.ringStage === 2 && frame.ring <= 0
  $('round').textContent = '第 ' + frame.round + ' / ' + rules.rounds + ' 局'
    + (suddenDeath ? ' · 突然死亡' : frame.ringStage ? ' · 缩圈 ' + frame.ringStage : '')
  $('round').classList.toggle('sudden-death', suddenDeath)
  const text = frame.riders.map(r => `<div class="team" style="--team:${COLORS[r.color ?? r.team]};opacity:${r.alive || r.lives > 0 ? 1 : .42}">
    <i></i><span>${lobby?.grouped ? `队 ${r.team + 1} · ` : ''}${escape(r.name)}</span><b>${r.lives}</b></div>`).join('')
  if ($('teams').dataset.previous !== text) { $('teams').innerHTML = text; $('teams').dataset.previous = text }
  const vehicleLabel = $('vehicle-label')
  vehicleLabel.dataset.spectating = String(!own?.alive && !!target)
  vehicleLabel.textContent = own?.alive ? '当前速度' : target ? '观战 · ' + target.name : '当前速度'
  $('speed').textContent = String(Math.round((target?.speed ?? 0) * 3.6)).padStart(3, '0')
  const motor = target && (target.powertrain ?? startPowertrain(target.speed))
  $('gear').textContent = motor ? 'D' + motor.gear + (motor.shift > 0 ? ' ↑' : motor.shift < 0 ? ' ↓' : '') : '—'
  $('rpm').textContent = motor ? Math.round(motor.rpm / 50) * 50 + ' RPM' : '— RPM'
  $('engine-readout').dataset.shift = String(Math.sign(motor?.shift ?? 0))
  const bar = $('rpm-bar')
  bar.style.width = clamp((motor?.rpm ?? 0) / POWERTRAIN.redline * 100, 0, 100) + '%'
  bar.classList.toggle('redline', (motor?.rpm ?? 0) >= POWERTRAIN.fullLoadUpshift * .94)
  const skillHud = $('skill-status')
  const touchSkill = $('touch').querySelector<HTMLButtonElement>('.touch-skill')
  const held = own?.alive ? own.skill?.held : undefined
  const boostLeft = own?.alive ? own.skill?.boostLeft ?? 0 : 0
  const activeSkill = held ?? (boostLeft > 0 ? 'boost' : undefined)
  const skill = activeSkill && SKILL_BALL.types[activeSkill]
  skillHud.hidden = !skill
  if (skill) {
    skillHud.style.setProperty('--skill-color', skill.color)
    skillHud.querySelector('b')!.textContent = skill.label
    skillHud.querySelector('span')!.textContent = held
      ? (held === 'jump' && !own?.grounded ? '落地后可用' : touchDevice() ? '点击技能' : getPad(preferences.padDevice)
        ? padLabel(preferences.pad.skill) : preferences.keys.skill.map(key => key.replace(/^Key/, '')).join(' / '))
      : boostLeft.toFixed(1) + ' 秒'
  }
  if (touchSkill) {
    touchSkill.dataset.ready = String(!!held && (held !== 'jump' || !!own?.grounded))
    if (skill) touchSkill.style.setProperty('--skill-color', skill.color)
  }
  $('out').hidden = !own?.alive || !own.out
  if (!$('out').hidden) $('out').textContent = '离开安全区 · ' + Math.max(0, rules.outsideTime - (own?.out ?? 0) / TICK_HZ).toFixed(1) + ' 秒'
  let notice = ''
  if (frame.phase === 'countdown') notice = String(Math.max(1, Math.ceil(frame.phaseLeft)))
  else if (frame.phase === 'break') {
    const winner = frame.winner === null ? '本局平局' : teamLabel(frame.winner, frame.riders) + ' 赢得本局'
    const activity = own?.alive ? '自由驾驶' : target ? '观战' : '等待结算'
    notice = winner + ' · ' + activity + ' ' + Math.ceil(frame.phaseLeft) + ' 秒'
  }
  else if (own && !own.alive && own.lives) notice = '等待复活'
  else if (own?.alive && own.speed < minimumSpeed + 2) {
    notice = '低速淘汰线 ' + rules.minimumSpeed + ' km/h · 请加速'
  }
  $('race-status').hidden = !notice
  $('race-status').textContent = notice
  $('race-status').dataset.phase = frame.phase
  $('race-status').classList.toggle('speed-warning', notice.endsWith('请加速'))
  const average = frameTimes.slice(-45).reduce((sum, n) => sum + n, 0) / Math.max(1, Math.min(45, frameTimes.length))
  $('stats').textContent = (average ? Math.round(1000 / average) : '—') + ' FPS' +
    (mode === 'local' && connection.latency !== undefined ? ' · ' + Math.round(connection.latency) + ' ms' : '')
  radar(riders, target)
}
function downloadReport() {
  const percentile = (numbers: number[]) => {
    if (!numbers.length) return null
    return Number(numbers.slice().sort((a, b) => a - b)[Math.ceil(numbers.length * .95) - 1].toFixed(2))
  }
  const averageFps = (samples: number[]) => {
    const elapsed = samples.reduce((sum, interval) => sum + interval, 0)
    return elapsed ? Number((1000 * samples.length / elapsed).toFixed(2)) : null
  }
  const frameTimeline = frameWindows.map(({ startSec, firstSample }, index) => {
    const samples = frameTimes.slice(firstSample, frameWindows[index + 1]?.firstSample)
    return { startSec, frames: samples.length, averageFps: averageFps(samples), p95FrameMs: percentile(samples) }
  })
  const gpuFrames = renderStages.flatMap(sample => sample.gpuFrameMs === undefined ? [] : [sample.gpuFrameMs])
  const gpuPasses = renderStages.flatMap(sample => sample.gpuPassMs === undefined ? [] : [sample.gpuPassMs])
  const allInputs = [...inputSamples.keyboard, ...inputSamples.touch].map(sample => sample.total)
  const timings = (source: InputSource) => {
    const samples = inputSamples[source]
    return {
      samples: samples.length,
      p95Ms: percentile(samples.map(sample => sample.total)),
      p95ToPredictionMs: percentile(samples.map(sample => sample.toPrediction)),
      p95PredictionToRenderMs: percentile(samples.map(sample => sample.toRender)),
    }
  }
  const result = { recordedAt: new Date().toISOString(), browser: navigator.userAgent,
    screen: [screen.width, screen.height], devicePixelRatio, backend: view?.engine.name,
    gpu: view?.adapterInfo(), renderSize: [view?.engine.getRenderWidth(), view?.engine.getRenderHeight()],
    viewport: [innerWidth, innerHeight],
    arena: arena.id, mode, rules, graphics: preferences.graphics, durationSec: Math.round((performance.now() - statsStarted) / 1000),
    frames: frameTimes.length, averageFps: averageFps(frameTimes),
    frameWindowSec: reportWindowMs / 1000, frameTimeline,
    browserCallbackFps: callbackSumMs ? Number((1000 * callbackCount / callbackSumMs).toFixed(2)) : null,
    snapshotHz: snapshotSumMs ? Number((1000 * snapshotCount / snapshotSumMs).toFixed(2)) : null,
    framesSkippedByCap,
    p95FrameMs: percentile(frameTimes), p95RenderCpuMs: percentile(renderCpu),
    renderStages: {
      p95DrawCalls: percentile(renderStages.map(sample => sample.drawCalls)),
      p95TrailUploadMs: percentile(renderStages.map(sample => sample.trailUploadMs)),
      totalTrailUploadBytes: renderStages.reduce((total, sample) => total + sample.trailUploadBytes, 0),
      p95TrailUploadBytes: percentile(renderStages.map(sample => sample.trailUploadBytes)),
      p95SceneSubmitMs: percentile(renderStages.map(sample => sample.sceneSubmitMs)),
      gpuFrameSamples: gpuFrames.length,
      p95GpuFrameMs: percentile(gpuFrames),
      gpuPassSamples: gpuPasses.length,
      p95GpuPassMs: percentile(gpuPasses),
    },
    p95RttMs: percentile(rtts), rttSamples: rtts.length,
    p95InputToRenderMs: percentile(allInputs), inputSamples: allInputs.length,
    inputBySource: { keyboard: timings('keyboard'), touch: timings('touch') },
    generatedTrailSegments: tailMarker,
    peakActiveTrailSegments: peakTails, observedRingStage, lastRoundPlayTimeSec: frame?.time, entrants: frame?.riders.length }
  const url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'deadline-performance.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 3000)
}
function driveLocally(rider: Rider, input: Input) {
  return drive(rider, input, arena, 1 / TICK_HZ, minimumSpeed)
}
function sendInput() {
  if (!frame || !acceptsDrivingInput()) return
  const input = controls.sampleDriving()
  input.seq = ++controls.seq
  const driving = frame.phase === 'playing' || frame.phase === 'break'
  const self = driving ? frame.riders.find(r => r.id === player) : undefined
  if (input.ability && !pendingAbility && self?.alive && self.skill?.held) pendingAbility = input.seq
  if (pendingAbility) input.ability = 'activate:' + pendingAbility
  else delete input.ability
  lastDrivingInput = input
  if (mode === 'solo') worker?.postMessage({ kind: 'input', input, id: player })
  else connection.drive(input)
  if (!self?.alive) return
  inputQueue.push(input)
  if (inputQueue.length > Math.ceil(TICK_HZ * 28 / 60)) inputQueue.shift()
  if (predicted) {
    predicted = driveLocally(predicted, input)
    predictionAhead = driveLocally(predicted, input)
    predictionAt = performance.now()
    if (waitingInput && input.seq > waitingInput.sequence) waitingInput.predictedAt ??= performance.now()
  }
}
const inputPeriod = 1000 / TICK_HZ
let inputDueAt = 0
let inputTimer: number | undefined
function acceptsDrivingInput() {
  return mode !== 'menu' && !!frame && frame.phase !== 'finished' && !document.hidden && controls.enabled
}
function syncInputTimer() {
  if (acceptsDrivingInput()) {
    if (inputTimer === undefined) {
      inputDueAt = performance.now()
      inputTimer = window.setTimeout(inputTick, 0)
    }
    return
  }
  if (inputTimer === undefined) return
  window.clearTimeout(inputTimer)
  inputTimer = undefined
  if (mode === 'menu' || !frame || frame.phase === 'finished') return
  const input = { ...NEUTRAL, seq: ++controls.seq }
  lastDrivingInput = input
  if (mode === 'solo') worker?.postMessage({ kind: 'input', input, id: player })
  else connection.drive(input)
}
function inputTick() {
  if (!acceptsDrivingInput()) { syncInputTimer(); return }
  const now = performance.now()
  if (now >= inputDueAt) {
    sendInput()
    // Drop missed input ticks after a stall rather than stepping prediction in bursts.
    inputDueAt += inputPeriod
    if (inputDueAt < now + inputPeriod / 2) inputDueAt = now + inputPeriod
  }
  inputTimer = window.setTimeout(inputTick, Math.max(1, Math.floor(inputDueAt - performance.now())))
}
setInterval(() => {
  if (mode === 'local') connection.ping()
}, 1000)

let previousRender = 0
let dueAt = 0
let lastCap: number | undefined
const standardFrameMs = 1000 / 60
let previousAnimation = 0
let previousCallbackMs = standardFrameMs
let fastestCadenceMs = standardFrameMs
let nextPadRefresh = 0
let showingPadHelp = false
const defaultHomeKeys = $('homekeys').innerHTML
function presentationDelay() {
  return Math.max(TICK_HZ / SNAPSHOT_HZ * (mode === 'solo' ? 1.5 : 2.5), TICK_HZ * (mode === 'solo' ? .0125 : .025))
}
function presentTrails(tick: number) {
  // Tail segments and interpolated remote bikes advance on the same clock.
  const visibleThrough = tick + rules.trailTime * TICK_HZ + .001
  let ready = 0
  while (ready < pendingTrails.length && pendingTrails[ready].until <= visibleThrough) ready++
  if (ready) view?.trailUpdate(pendingTrails.splice(0, ready), 0, false)
}
function animation(now: number) {
  requestAnimationFrame(animation)
  if (!document.hidden) {
    if (currentPanel === 'settings' && openTab === 'input' && now >= nextPadRefresh) {
      refreshPadOptions()
      nextPadRefresh = now + 250
    }
    const scope = dialog.open ? dialog : mode === 'menu' ? $('home') : controls.editing ? $('layout-bar') : null
    const pad = getPad(preferences.padDevice)
    if (mode === 'menu' && Boolean(pad) !== showingPadHelp) {
      showingPadHelp = Boolean(pad)
      if (showingPadHelp) $('homekeys').textContent = '十字键／左摇杆 导航 · 确认／返回可在设置中改键'
      else if (touchDevice()) $('homekeys').textContent = '触屏操作 · 横屏体验'
      else $('homekeys').innerHTML = defaultHomeKeys
    }
    menuPad.poll(pad, preferences, now, scope, binding || !document.hasFocus(),
      () => { if (dialog.open) closePanel(); else if (controls.editing) $('layout-done').click() }, togglePause)
  }
  if (!view || document.hidden) { previousRender = 0; return }
  canvas.dataset.bikeModel = view.modelSource
  canvas.dataset.arenaModel = view.arenaModelSource
  const cap = preferences.graphics.fps
  const measuringRace = frame?.phase === 'playing' && (mode !== 'solo' || !soloPaused())
  if (previousAnimation) {
    const callbackMs = now - previousAnimation
    // Use consecutive browser callbacks, including frames skipped by the FPS cap.
    if (callbackMs > 1 && previousCallbackMs > 1) {
      fastestCadenceMs = Math.min(fastestCadenceMs, Math.max(callbackMs, previousCallbackMs))
    }
    if (measuringRace && callbackMs > 0 && callbackMs < 1000) {
      callbackCount++
      callbackSumMs += callbackMs
    }
    previousCallbackMs = callbackMs
  }
  previousAnimation = now
  if (cap !== lastCap) { dueAt = now; lastCap = cap }
  if (cap > 0 && now + .55 < dueAt) {
    if (measuringRace) framesSkippedByCap++
    return
  }
  const measuredInterval = previousRender ? now - previousRender : undefined
  const interval = measuredInterval ?? 16.67
  previousRender = now
  if (cap > 0) {
    const interval = 1000 / cap
    dueAt += interval
    if (dueAt < now - interval) dueAt = now + interval
  }
  const dt = Math.min(interval / 1000, .09)
  if (mode === 'menu') { view.menu(dt, now); return }
  if (!frame) return
  if (measuringRace && measuredInterval !== undefined && interval > 0 && interval < 1000 && frameTimes.length < 220_000) {
    const startSec = Math.floor(Math.max(0, now - statsStarted) / reportWindowMs) * reportWindowMs / 1000
    if (frameWindows.at(-1)?.startSec !== startSec) frameWindows.push({ startSec, firstSample: frameTimes.length })
    frameTimes.push(interval)
  }
  const resolutionBudgetMs = cap > 0 ? Math.max(1000 / cap, fastestCadenceMs) : fastestCadenceMs
  if (measuringRace) view.measure(dt, resolutionBudgetMs / 1000)
  const rear = controls.sampleRearView()
  const targetTick = clamp(frame.tick - presentationDelay() + Math.max(0, now - received) / inputPeriod, renderFrames[0]?.tick ?? frame.tick, frame.tick)
  const adjustment = remoteRenderTick === undefined ? 1 : clamp(1 + (targetTick - remoteRenderTick - dt * TICK_HZ) * .1, .8, 1.2)
  remoteRenderTick = clamp(remoteRenderTick === undefined ? targetTick : remoteRenderTick + dt * TICK_HZ * adjustment,
    renderFrames[0]?.tick ?? frame.tick, frame.tick)
  const upper = renderFrames.findIndex(state => state.tick >= remoteRenderTick!)
  const to = renderFrames[upper] ?? frame
  const from = renderFrames[Math.max(0, upper - 1)] ?? to
  const t = to.tick === from.tick ? 1 : clamp((remoteRenderTick - from.tick) / (to.tick - from.tick), 0, 1)
  const riders = frame.riders.map(r => {
    if (!r.alive) return r
    if (r.id === player && predicted) {
      // Apply local input directly and ease only the authority's correction.
      const remaining = Math.exp(-32 * dt)
      correction.x *= remaining
      correction.y *= remaining
      correction.z *= remaining
      correction.yaw *= remaining
      const pose = samplePrediction(predicted, predictionAhead, now)
      return { ...pose, x: pose.x + correction.x, y: pose.y + correction.y,
        z: pose.z + correction.z, yaw: pose.yaw + correction.yaw }
    }
    const last = from.riders.find(p => p.id === r.id)
    const next = to.riders.find(p => p.id === r.id)
    return last?.alive && next?.alive && last.protectedUntil === r.protectedUntil && next.protectedUntil === r.protectedUntil
      ? blended(last, next, t) : r
  })
  const local = riders.find(r => r.id === player && r.alive)
  const target = local ?? riders.find(r => r.id === cameraRider && r.alive) ?? riders.find(r => r.alive)
  cameraRider = target?.id
  canvas.dataset.view = controls.first ? 'first' : 'third'
  canvas.dataset.rear = String(rear)
  const renderStart = performance.now()
  presentTrails(remoteRenderTick)
  view.showSkillBalls(frame.skillBalls ?? [], now)
  const renderTiming = view.race(riders, cameraRider ?? player, controls.first, rear, frame.ring, dt,
    frame.phase === 'playing' ? frame.tick + clamp((now - received) / inputPeriod, 0, 2) : Infinity, minimumSpeed, lookYaw, lookPitch,
    local?.id, controls.enabled ? lastDrivingInput?.steer ?? 0 : 0)
  if (measuringRace && renderCpu.length < 220_000) {
    renderCpu.push(performance.now() - renderStart)
    renderStages.push(renderTiming)
  }
  if (waitingInput?.predictedAt !== undefined && local && predicted && predicted.ack > waitingInput.sequence) {
    const renderedAt = performance.now()
    const elapsed = renderedAt - waitingInput.at
    const samples = inputSamples[waitingInput.source]
    if (samples.length < 5000) samples.push({ total: elapsed, toPrediction: waitingInput.predictedAt - waitingInput.at,
      toRender: renderedAt - waitingInput.predictedAt })
    waitingInput = undefined
  }
  audio?.ride(target, frame.phase !== 'finished' && (!dialog.open || mode === 'local'), preferences.volume)
  renderHud(now, target, riders)
}

$('solo').onclick = () => { void audio?.unlock().catch(console.warn); setupSolo() }
$('lan').onclick = openLanes
$('settings').onclick = () => { settingsBack = false; showSettings() }
$('pause').onclick = pause
$('close-panel').onclick = closePanel
$('report').onclick = downloadReport
$('layout-reset').onclick = () => { preferences.positions = defaults().positions; controls.build(); save() }
$('layout-done').onclick = () => { setTouchLayout(false); showSettings() }
dialog.addEventListener('cancel', event => { event.preventDefault(); if (!binding) closePanel() })
function noteDrivingInput(source: InputSource) {
  if (controls.enabled && !document.hidden && frame?.phase === 'playing'
      && frame.riders.some(rider => rider.id === player && rider.alive)) {
    const now = performance.now()
    waitingInput = { at: now, sequence: controls.seq, source }
    // Apply a fresh button press in the current event turn instead of waiting for the timer.
    sendInput()
    inputDueAt = now + inputPeriod
  }
}
window.addEventListener('keydown', event => {
  if (event.code === 'Escape' && !event.repeat && !event.defaultPrevented && !document.pointerLockElement
      && (currentPanel === 'pause' || (!dialog.open && mode !== 'menu' && !controls.editing))) {
    event.preventDefault()
    togglePause()
  }
  if (!event.repeat && ['left', 'right', 'throttle', 'brake'].some(action => preferences.keys[action as Action].includes(event.code))) {
    noteDrivingInput('keyboard')
  }
})
function moveMouseLook(dx: number, dy: number) {
  const yaw = lookYaw + dx * .003
  lookYaw = controls.first ? clamp(yaw, -1.65, 1.65) : Math.atan2(Math.sin(yaw), Math.cos(yaw))
  lookPitch = clamp(lookPitch - dy * .003, -.57, .53)
  canvas.dataset.lookYaw = String(lookYaw)
}
window.addEventListener('pointerdown', event => {
  if (event.target !== canvas || event.pointerType !== 'mouse' || event.button !== 0 || !controls.enabled || document.pointerLockElement) return
  mouseDrag = { id: event.pointerId, x: event.clientX, y: event.clientY }
  canvas.setPointerCapture(event.pointerId)
  try { void canvas.requestPointerLock?.()?.catch(() => {}) } catch { /* use drag when pointer lock is unavailable */ }
})
window.addEventListener('pointermove', event => {
  if (!controls.enabled || document.pointerLockElement || !mouseDrag || mouseDrag.id !== event.pointerId) return
  moveMouseLook(event.clientX - mouseDrag.x, event.clientY - mouseDrag.y)
  mouseDrag.x = event.clientX
  mouseDrag.y = event.clientY
})
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) window.addEventListener(type, event => {
  if ((event as PointerEvent).pointerId === mouseDrag?.id) mouseDrag = undefined
}, true)
document.addEventListener('mousemove', event => {
  if (controls.enabled && document.pointerLockElement === canvas) moveMouseLook(event.movementX, event.movementY)
})
document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement === canvas && controls.enabled) mouseDrag = undefined
  else resetMouseLook()
})
window.addEventListener('resize', () => view?.resize())
window.addEventListener('blur', () => { waitingInput = undefined; resetMouseLook() })
document.addEventListener('visibilitychange', () => {
  previousRender = 0
  previousAnimation = 0
  previousCallbackMs = fastestCadenceMs = standardFrameMs
  syncRacingActivity()
  if (document.hidden) {
    waitingInput = undefined
    resetMouseLook()
    audio?.ride(undefined, false, preferences.volume)
  }
})
window.addEventListener('pointerdown', () => { void audio?.unlock().catch(console.warn) }, { once: true })
if (touchDevice()) $('homekeys').textContent = '触屏操作 · 横屏体验'
if (localRoomServer) {
  const params = new URLSearchParams(location.search)
  if (params.has('room') || params.get('lan') === '1') openLanes()
  else refreshInviteHosts()
} else if (new URLSearchParams(location.search).has('peer')) openLanes()
renderReady = loadArt().then(async art => {
  audio = new Audio(art)
  const renderer = await View.create(canvas, art, preferences.graphics, new URLSearchParams(location.search).get('gpuTiming') === '1')
  canvas = renderer.engine.getRenderingCanvas() ?? canvas
  renderer.engine.onContextLostObservable.add(() => toast('图形上下文已丢失，等待浏览器恢复'))
  renderer.engine.onContextRestoredObservable.add(() => toast('图形上下文已恢复'))
  view = renderer
  renderer.arenaScene(ARENAS[0])
  renderer.menu(0, performance.now())
  await renderer.scene.whenReadyAsync()
  canvas.classList.add('render-ready')
  const webGpu = renderer.engine.isWebGPU
  const fallback = !webGpu && preferences.graphics.backend === 'webgpu'
  $('runtime').textContent = (webGpu ? 'WEBGPU' : 'WEBGL 2') + ' · 准备就绪' + (fallback ? '（WebGPU 不可用）' : '')
  canvas.dataset.gpu = JSON.stringify(renderer.adapterInfo())
  return renderer
}).catch(error => {
  $('runtime').textContent = (error as Error).message
  toast((error as Error).message)
  throw error
})
void renderReady.catch(() => {})
connection.restore(new URLSearchParams(location.search).get(localRoomServer ? 'room' : 'peer'), !localRoomServer)
requestAnimationFrame(animation)
if (import.meta.env.PROD && window.isSecureContext && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register(import.meta.env.BASE_URL + 'sw.js').catch(console.warn)
  })
}

