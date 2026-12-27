import './style.css'
import { CAMERA, DEFAULT_RULES, DEFAULT_SOLO, DEVICE_BENCHMARK_RULES, RULE_LIMITS, COLORS, POWERTRAIN, QUALITY, SKILL_BALL, SNAPSHOT_HZ, TICK_HZ, readRules, suddenDeathStart } from './config/defaults.ts'
import { startPowertrain } from './shared/powertrain.ts'
import type { Rules } from './config/defaults.ts'
import { ARENAS, arenaById } from './shared/maps.ts'
import type { Arena } from './shared/maps.ts'
import { clamp, drive, mix } from './shared/physics.ts'
import { NEUTRAL } from './shared/protocol.ts'
import type { Driver, Elimination, Frame, Input, Lobby, Rider, StartData, Trail } from './shared/protocol.ts'
import { Controls, VOLUMES, autoGraphics, defaults, getPad, keyLabel, listPads, padDeviceKey, padLabel, pressedPadCodes, readPreferences, savePreferences, touchDevice } from './client/input.ts'
import type { Action, MenuAction, Preferences, TouchAction } from './client/input.ts'
import { MenuPad, navigateMenuByKey, stepMenuInput } from './client/menuPad.ts'
import { GyroSteering } from './client/gyro.ts'
import type { View } from './client/render.ts'
import { RaceMetrics, type InputSource } from './client/raceMetrics.ts'
import { loadArt } from './client/art.ts'
import { Audio } from './client/audio.ts'
import { exposure, FlashScreen } from './client/flash.ts'
import { shareableMusic, victoryClips } from './shared/soundtrack.ts'
import { musicSettings } from './client/musicSettings.ts'
import { roundBanner } from './client/roundBanner.ts'
import { MUSIC_HASH } from './client/musicCode.ts'
import { startCountdown, suddenDeathCountdown } from './client/cues.ts'
import { musicScene } from './client/music.ts'
import { Connection } from './client/network.ts'
import { roomInvite, SERVER_ADDRESS_KEY } from './client/serverAddress.ts'
import { MatchWakeLock } from './client/wakeLock.ts'
import { bindDisplay, bindLandscape, prepareOffline, refreshDisplay } from './client/display.ts'
import { colorPicker, escape, guestBrief, liveTable, raceSetup, roomRoster, scoreTable, settings, sliderText } from './client/templates.ts'
import { siteRoot } from './client/site.ts'
import { watchUpdates } from './client/updates.ts'

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const wordmarkLetters = [...'DEADLINE'].map(letter =>
  `<span${letter === 'I' ? ' class="wordmark-trail"' : ''}>${letter}</span>`).join('')
$('app').innerHTML = `
  <canvas id="world" aria-label="3D 竞技场"></canvas>
  <div id="flash" aria-hidden="true" hidden></div>
  <main id="home">
    <div id="loading" role="progressbar" aria-label="正在加载竞技场"></div>
    <section class="hero">
      <div class="hero-copy">
        <h1 class="wordmark" aria-label="DEADLINE">
          <span class="wordmark-text" aria-hidden="true">
            <span class="wordmark-glow">${wordmarkLetters}</span>
            <span class="wordmark-rim">${wordmarkLetters}</span>
            <span class="wordmark-outline">${wordmarkLetters}</span>
            <span class="wordmark-fill">${wordmarkLetters}</span>
            <span class="wordmark-edge">${wordmarkLetters}</span>
            <span class="wordmark-sweep">${wordmarkLetters}</span>
          </span>
        </h1>
        <nav aria-label="游戏模式">
          <button id="solo" class="menu" type="button" data-menu-highlight><strong>单人游戏</strong><span class="menu-arrow" aria-hidden="true">→</span></button>
          <button id="lan" class="menu" type="button"><strong>多人联机</strong><span class="menu-arrow" aria-hidden="true">→</span></button>
          <button id="settings" class="menu" type="button"><strong>设置</strong><span class="menu-arrow" aria-hidden="true">→</span></button>
        </nav>
      </div>
    </section>
    <small class="build-id">BUILD <b>${import.meta.env.VITE_BUILD_HASH}</b></small>
    <button type="button" class="primary" data-update hidden></button>
    <a class="repo-link" href="https://github.com/Blue-Flag-666/Deadline" target="_blank" rel="noopener noreferrer"
      aria-label="在新标签页打开 Deadline 的 GitHub 仓库">
      <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <path d="M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656"/>
      </svg>
    </a>
  </main>
  <div id="hud" hidden aria-label="比赛状态">
    <div class="race-top"><div class="race-data"><b id="race-map"></b><small id="round"></small>
      <small id="sudden-death-countdown" class="sudden-death" hidden></small></div><div id="teams" title="按住查看战况"></div>
    <button id="pause" class="icon-button" type="button" aria-label="比赛菜单"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 3h4v14H4zm8 0h4v14h-4z"/></svg></button></div>
    <div id="notices">
      <section id="round-result" role="status"></section>
      <div id="race-status" hidden></div>
      <div id="respawn-countdown" role="timer" hidden>重生倒计时<b id="respawn-seconds"></b></div>
      <div id="race-hint" hidden></div><div id="out" hidden></div>
    </div>
    <div id="feed" aria-live="polite"></div>
    <div id="radar" role="img" aria-label="俯视小地图">
      <canvas id="radar-map" width="336" height="336"></canvas>
      <canvas id="radar-focus" width="336" height="336"></canvas>
    </div>
    <div class="vehicle" id="instruments">
      <div id="skill-status" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 17l8-6 8 6M4 10l8-6 8 6"/><path d="M12 1v22M1 12h22M5 5l14 14M5 19 19 5"/></svg><b></b><span></span></div>
      <div id="spectator" hidden>
        <button type="button" id="previous-rider" aria-label="切换到上一名车手" aria-keyshortcuts="ArrowLeft" title="上一名车手（←）">‹</button>
        <small id="vehicle-label" aria-live="polite"></small>
        <button type="button" id="next-rider" aria-label="切换到下一名车手" aria-keyshortcuts="ArrowRight" title="下一名车手（→）">›</button>
      </div>
      <div class="speed-readout">
        <div id="engine-readout"><b id="gear">1</b></div>
        <strong id="speed" aria-label="时速">0</strong><span>KM/H</span>
      </div>
      <div class="meter"><i id="rpm-bar"></i></div>
      <div class="engine-line"><span id="rpm">1500 RPM</span><span id="vehicle-state"></span></div>
    </div>
    <div class="telemetry"><button id="report" type="button" title="下载性能记录" aria-label="下载性能记录"><span id="stats"></span></button></div>
    <section id="live-board" hidden aria-label="本场战况"></section>
  </div>
  <div id="touch" hidden></div>
  <div id="layout-bar" hidden><b>拖动按钮调整位置</b><button type="button" id="layout-reset" class="secondary">恢复布局</button><button type="button" id="layout-done" class="primary">完成</button></div>
  <dialog id="panel" aria-labelledby="panel-title"><div class="panel-top"><h2 id="panel-title"></h2>
    <button type="button" class="primary" data-update hidden></button>
    <button id="close-panel" class="icon-button" type="button" aria-label="关闭">×</button></div>
  <div id="panel-content"></div><p id="status" role="status" hidden></p></dialog>
  <div id="toast" role="status" hidden></div>
  <dialog id="landscape" aria-labelledby="rotate-title">
    <svg viewBox="0 0 120 108" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="39" y="10" width="42" height="82" rx="8" opacity=".28" stroke-dasharray="4 7"/>
      <path d="M91 16q16 6 17 23m-9-7 9 8 8-10" stroke="#fa88dd"/>
      <rect x="17" y="49" width="86" height="45" rx="8"/>
      <path d="M93 67v9M38 80l15-17h9L47 80zm18 0 15-17h6L62 80z" fill="currentColor" stroke-width="2"/>
    </svg>
    <h2 id="rotate-title">请将设备横放</h2>
    <p>横屏后自动继续，请确保已开启屏幕旋转</p>
    <button type="button" class="primary" hidden>全屏横向显示</button>
  </dialog>
`
let canvas = $<HTMLCanvasElement>('world')
const flash = new FlashScreen($('flash'))
let lookYaw = 0
let lookPitch = 0
let rearView = false
let lookDrag: { id: number; x: number; y: number } | undefined
let mouseLookLocked = false
function centerLook() {
  lookYaw = lookPitch = 0
  canvas.dataset.lookYaw = '0'
}
// Menus need the pointer, but releasing it must not change the camera angles.
function releaseLookInput() {
  lookDrag = undefined
  mouseLookLocked = false
  if (document.pointerLockElement === canvas) document.exitPointerLock()
}
const dialog = $<HTMLDialogElement>('panel')
const landscape = $<HTMLDialogElement>('landscape')
const liveBoard = $('live-board')
let boardHold: 'Tab' | number | undefined
let lastBoard = ''
const preferences = readPreferences()
if (preferences.preset === 'auto') Object.assign(preferences.graphics, autoGraphics(), { dynamic: true })
function viewSettings() {
  return { ...preferences.graphics, automaticTouch: preferences.preset === 'auto' && touchDevice() }
}
const save = () => savePreferences(preferences)
const gyro = new GyroSteering(gyroChanged)
const controls = new Controls(preferences, $('touch'), save, () => noteDrivingInput('touch'), gyro)
const menuPad = new MenuPad()
const awakeButton = document.createElement('button')
awakeButton.id = 'screen-awake'
awakeButton.className = 'secondary'
awakeButton.type = 'button'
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
let graphicsLost = false
let audio: Audio | undefined
let worker: Worker | undefined
let soloMatch: StartData | undefined
let mode: 'menu' | 'solo' | 'local' = 'menu'
let arena = ARENAS[0]
let rules: Rules = { ...DEFAULT_RULES }
let minimumSpeed = rules.minimumSpeed / 3.6
let lobby: Lobby | undefined
let player = 'me'
let frame: Frame | undefined
const renderFrames: Frame[] = []
const pendingTrails: Trail[] = []
let remoteRenderTick: number | undefined
let received = 0
let cameraRider: string | undefined
let crash: Elimination | undefined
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
let radarFrozen = false
let openTab: 'graphics' | 'music' | 'input' | 'touch' = 'graphics'
let closeSettings: (() => void) | undefined
let settingsBack = false
let binding = false
let resultShown = false
let metrics = new RaceMetrics()
let callbackCount = 0
let callbackSumMs = 0
let framesSkippedByCap = 0
let snapshotCount = 0
let snapshotSumMs = 0
let waitingInput: { at: number; sequence: number; source: InputSource; predictedAt?: number } | undefined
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
  if (currentPanel === 'lan') {
    for (const button of dialog.querySelectorAll<HTMLButtonElement | HTMLInputElement>('#panel-content :is(button,input)')) {
      button.disabled = connection.joining || connection.reconnecting
    }
  }
  if (!dialog.open) { if (text !== '已连接') toast(text); return }
  const notice = $('status')
  notice.textContent = text
  notice.hidden = text === ''
  if (text && notice.parentElement !== dialog) notice.scrollIntoView({ block: 'nearest' })
}
function panel(title: string, html: string, kind: string) {
  closeSettings?.()
  closeSettings = undefined
  releaseBoard()
  releaseLookInput()
  currentPanel = kind
  dialog.dataset.kind = kind
  const setup = ['solo', 'lan', 'room'].includes(kind)
  dialog.classList.toggle('menu-page', setup || kind === 'settings')
  $('panel-title').textContent = title
  $('panel-content').innerHTML = html
  $('status').hidden = true
  // Connection messages must leave the room controls accessible on short screens.
  if (setup) $('panel-title').after($('status'))
  else dialog.append($('status'))
  if (!dialog.open) {
    dialog.showModal()
    // An invitation or a network event can open a panel while still portrait.
    if (landscape.open) { landscape.close(); landscape.showModal() }
  }
  controls.clear()
  controls.releaseGamepad()
  controls.enabled = false
  syncRacingActivity()
}
function hidePanel() {
  if (graphicsLost && mode === 'solo' && currentPanel === 'pause') return
  closeSettings?.()
  closeSettings = undefined
  cancelBind()
  controls.releaseGamepad()
  dialog.querySelector<HTMLDialogElement>('dialog[open]')?.close()
  dialog.close()
  currentPanel = ''
  updateTouch()
  syncRacingActivity()
  if (mode === 'menu') void updates.check()
}
function canPresent() { return !document.hidden && !graphicsLost && !landscape.open }
function soloPaused() { return !canPresent() || dialog.open || controls.editing }
function syncAudio() {
  const active = canPresent() && (frame?.phase === 'finished' || mode !== 'solo' || !soloPaused())
  const dead = (frame?.phase === 'playing' || frame?.phase === 'break') && frame.riders.find(r => r.id === player)?.alive === false
  const editingMusic = currentPanel === 'settings' && openTab === 'music'
  audio?.setActive(active, musicScene(mode === 'menu', frame), dead, frame, editingMusic)
}
function localVictory() {
  return preferences.victoryEnabled ? victoryClips(preferences.victory) : []
}
function roomVictory() {
  return localVictory().filter(clip => shareableMusic(clip.url, location.origin))
}
function updateVictory() {
  const message = { kind: 'victory', victory: lobby ? roomVictory() : localVictory() }
  if (lobby) connection.send(message)
  else worker?.postMessage(message)
}
function syncRacingActivity() {
  heldFrame = false
  syncAudio()
  worker?.postMessage({ kind: 'pause', paused: soloPaused() })
  syncInputTimer()
}
function setTouchLayout(editing: boolean) {
  controls.clear()
  controls.editing = editing
  controls.build()
  $('home').hidden = editing || mode !== 'menu'
  $('layout-bar').hidden = !editing
  updateTouch()
}
function updateTouch() {
  controls.enabled = mode !== 'menu' && !dialog.open && !controls.editing && !graphicsLost && !landscape.open
  $('touch').hidden = !controls.editing && !(controls.enabled && touchDevice())
}
function readForm(form: HTMLFormElement) {
  const fields = new FormData(form)
  const overrides: Record<string, unknown> = { friendlyFire: fields.has('rule-friendlyFire'), shrinking: fields.has('rule-shrinking') }
  for (const key of Object.keys(RULE_LIMITS)) overrides[key] = Number(fields.get('rule-' + key))
  return { arena: String(fields.get('arena')), rules: readRules(overrides),
    bots: Number(fields.get('bots')), difficulty: Number(fields.get('difficulty')), grouped: fields.has('grouped') }
}
function connectColorPicker(onChange: (color: number) => void) {
  for (const radio of dialog.querySelectorAll<HTMLInputElement>('input[name=color]')) {
    radio.onchange = () => {
      $('color-name').textContent = radio.getAttribute('aria-label')
      onChange(Number(radio.value))
    }
  }
}
function updateArenaPreview() {
  const diagram = $<HTMLCanvasElement>('arena-preview')
  const room = currentPanel === 'room' ? lobby : undefined
  const map = arenaById(dialog.querySelector<HTMLSelectElement>('select[name=arena]')?.value ?? room?.arena ?? DEFAULT_SOLO.arena)
  const dimensions = map.bowlDepth ? `直径 ${map.half * 2} 米` : `${map.half * 2} × ${map.half * 2} 米`
  const name = $('arena-name')
  if (name) name.textContent = map.name
  $('arena-description').textContent = map.description
  $('arena-size').textContent = dimensions
  dialog.querySelector<HTMLElement>('.arena-legend')!.hidden = !!map.bowlDepth

  // The simulation assigns spawns to the roster in order, then adds AI in unused colors.
  const humans = room ? room.players.map(p => p.color ?? p.team)
    : [Number(dialog.querySelector<HTMLInputElement>('input[name=color]:checked')?.value ?? preferences.color)]
  const self = room ? room.players.findIndex(p => p.id === player) : 0
  const bots = dialog.querySelector<HTMLInputElement>('input[name=bots]')?.valueAsNumber ?? room?.bots ?? 0
  const colors = humans.concat(COLORS.map((_, i) => i).filter(i => !humans.includes(i)).slice(0, Math.max(0, bots)))
  diagram.setAttribute('aria-label', `${map.name}俯视图，${dimensions}，${colors.length} 名车手，圆圈标记你的起点`)
  drawArenaPreview(diagram, map, colors, self)
}
function drawArenaPreview(diagram: HTMLCanvasElement, map: Arena, colors: number[], self: number) {
  const ctx = diagram.getContext('2d')
  const width = diagram.clientWidth
  if (!ctx || !width) return
  const size = 336, center = size / 2, inset = 12, span = size - inset * 2
  // Keep the grid a full device pixel wide on short screens.
  const pixels = Math.round(width * Math.min(devicePixelRatio, 2))
  if (pixels !== diagram.width) diagram.width = diagram.height = pixels
  const pixel = size / pixels
  ctx.setTransform(1 / pixel, 0, 0, 1 / pixel, 0, 0)
  ctx.clearRect(0, 0, size, size)
  ctx.lineWidth = Math.max(1.5, pixel)
  if (!map.bowlDepth) {
    const grid = ctx.createRadialGradient(center, center, 0, center, center, span * .7)
    grid.addColorStop(0, '#142f41')
    grid.addColorStop(1, '#071622')
    ctx.fillStyle = grid
    ctx.fillRect(inset, inset, span, span)
    ctx.strokeStyle = '#87e6ff22'
    ctx.lineWidth = Math.max(1, pixel)
    ctx.beginPath()
    for (let i = 1; i < 12; i++) {
      const p = inset + i * span / 12
      ctx.moveTo(inset, p); ctx.lineTo(size - inset, p)
      ctx.moveTo(p, inset); ctx.lineTo(p, size - inset)
    }
    ctx.stroke()
    ctx.strokeStyle = '#548599'
    ctx.strokeRect(inset, inset, span, span)
    ctx.strokeStyle = '#87efff'
    ctx.lineWidth = Math.max(2, pixel)
    for (let i = 0; i < 4; i++) {
      ctx.save()
      ctx.translate(center, center)
      ctx.rotate(i * Math.PI / 2)
      ctx.translate(-center, -center)
      ctx.beginPath()
      ctx.moveTo(inset, inset + 14); ctx.lineTo(inset, inset); ctx.lineTo(inset + 14, inset)
      ctx.stroke()
      ctx.restore()
    }
  }
  const scale = span / (map.half * 2)
  drawArenaFeatures(ctx, map, center, scale)
  const marker = clamp(156 / width, 1, 1.6)
  map.spawns.forEach((spawn, i) => {
    const color = COLORS[colors[i]]
    ctx.save()
    ctx.translate(center + spawn.x * scale, center - spawn.z * scale)
    ctx.rotate(spawn.yaw)
    ctx.scale(marker, marker)
    if (i === self) {
      ctx.strokeStyle = color
      ctx.lineWidth = Math.max(1.8, pixel / marker)
      ctx.beginPath()
      ctx.arc(0, 0, 15, 0, Math.PI * 2)
      ctx.stroke()
    }
    ctx.fillStyle = color ?? '#506676'
    if (color) { ctx.shadowColor = color; ctx.shadowBlur = 8 / pixel }
    else ctx.scale(.65, .65)
    ctx.beginPath()
    ctx.moveTo(0, -10); ctx.lineTo(7, 7); ctx.lineTo(0, 4); ctx.lineTo(-7, 7)
    ctx.fill()
    ctx.restore()
  })
}
function updateStepLimits(input: HTMLInputElement) {
  const buttons = input.parentElement!.querySelectorAll('button')
  buttons[0].disabled = input.readOnly || input.valueAsNumber <= Number(input.min)
  buttons[1].disabled = input.readOnly || input.valueAsNumber >= Number(input.max)
}
function connectMatchForm(form: HTMLFormElement) {
  form.addEventListener('invalid', event => {
    const section = (event.target as Element).closest('details')
    if (section) section.open = true
  }, true)
  const select = form.querySelector<HTMLSelectElement>('select[name=arena]')!
  for (const button of form.querySelectorAll<HTMLButtonElement>('[data-cycle]')) {
    button.onclick = () => {
      select.selectedIndex = (select.selectedIndex + Number(button.dataset.cycle) + select.length) % select.length
      updateArenaPreview()
    }
  }
  for (const button of form.querySelectorAll<HTMLButtonElement>('[data-step]')) {
    button.onclick = () => stepMenuInput(button.parentElement!.querySelector('input')!, Number(button.dataset.step))
  }
  const difficulty = form.elements.namedItem('difficulty') as HTMLInputElement
  const track = difficulty.parentElement!
  const levels = track.querySelectorAll('span')
  const update = () => {
    const selected = difficulty.valueAsNumber - 1
    track.style.setProperty('--level', String(selected))
    levels.forEach((level, i) => level.classList.toggle('selected', i === selected))
    difficulty.setAttribute('aria-valuetext', levels[selected].textContent!)
    for (const field of form.querySelectorAll<HTMLInputElement>('.stepper input')) updateStepLimits(field)
    const shrinking = (form.elements.namedItem('rule-shrinking') as HTMLInputElement).checked
    const respawn = (form.elements.namedItem('rule-respawnTime') as HTMLInputElement).value
    $('rules-summary').textContent = `${shrinking ? '两阶段缩圈' : '不缩圈'} · 复活 ${respawn} 秒`
  }
  form.oninput = event => {
    update()
    if ((event.target as Element).matches('[name=arena],[name=bots],[name=color]')) updateArenaPreview()
  }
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
const SOLO_SETUP = 'deadline/solo/v1'
function soloSetup(draft?: ReturnType<typeof readForm>) {
  try {
    const saved = draft ? { ...draft, version: 2 } : JSON.parse(localStorage.getItem(SOLO_SETUP) ?? 'null')
    if (saved && ARENAS.some(map => map.id === saved.arena) && Number.isInteger(saved.bots)
        && saved.bots >= 1 && saved.bots <= 7 && [1, 2, 3].includes(saved.difficulty)) {
      const rules = readRules(saved.rules)
      // Older forms saved every field, including the previous two-second default.
      if (!saved.version && rules.respawnTime === 2) rules.respawnTime = DEFAULT_RULES.respawnTime
      return { arena: saved.arena, bots: saved.bots, difficulty: saved.difficulty, rules }
    }
  } catch { /* unavailable storage or obsolete rules */ }
  return { ...DEFAULT_SOLO, rules: DEFAULT_RULES }
}
function setupSolo(draft?: ReturnType<typeof readForm>) {
  const setup = soloSetup(draft)
  panel('单人游戏', raceSetup(setup, { color: preferences.color }), 'solo')
  updateArenaPreview()
  connectColorPicker(color => { preferences.color = color; save() })
  const form = $<HTMLFormElement>('match-form')
  connectMatchForm(form)
  dialog.scrollTop = 0
  offerBenchmarkPreset(form)
  $('reset-solo').onclick = () => {
    try { localStorage.removeItem(SOLO_SETUP) } catch { /* private browsing */ }
    setupSolo()
  }
  form.querySelector<HTMLButtonElement>('[type=submit]')?.focus({ preventScroll: true })
  form.onsubmit = async event => {
    event.preventDefault()
    const settings = readForm(event.currentTarget as HTMLFormElement)
    if (!new URLSearchParams(location.search).has('benchmark')) {
      try { localStorage.setItem(SOLO_SETUP, JSON.stringify({ ...settings, version: 2 })) } catch { /* private browsing */ }
    }
    if (!await readyToPlay(form)) return
    const color = Number(form.querySelector<HTMLInputElement>('input[name=color]:checked')!.value)
    const botColors = COLORS.map((_, i) => i).filter(i => i !== color)
    const drivers: Driver[] = [{ id: 'me', name: preferences.name, team: 0, color },
      ...Array.from({ length: settings.bots }, (_, i) => ({ id: 'bot-' + i, name: 'AI ' + (i + 1), team: i + 1, color: botColors[i], bot: settings.difficulty }))]
    void solo({ arena: settings.arena, rules: settings.rules, drivers })
  }
}
async function solo(start: StartData) {
  const submit = dialog.querySelector<HTMLButtonElement>('#match-form [type=submit], #rematch')
  try {
    if (!canvas.classList.contains('render-ready') && submit) {
      submit.disabled = true
      status('正在加载竞技场…')
    }
    await renderReady
    if (submit && (!dialog.open || !submit.isConnected)) return
    if (graphicsLost) { status('正在恢复画面，请稍后重试'); return }
    void audio?.unlock().catch(console.warn)
    connection.close()
    lobby = undefined
    player = 'me'
    worker?.terminate()
    worker = new Worker(new URL('./client/solo.worker.ts', import.meta.url), { type: 'module' })
    worker.addEventListener('message', event => {
      if (event.currentTarget !== worker) return
      if (event.data.kind === 'restarted') restartView(event.data.frame)
      else accept(event.data as Frame)
    })
    worker.addEventListener('error', () => { home(); toast('单机模拟加载失败') })
    soloMatch = start
    begin('solo', start.arena, start.rules)
    worker.postMessage({ kind: 'start', start, victory: localVictory() })
    syncRacingActivity()
  } catch (error) { status((error as Error).message) }
  finally { if (submit) submit.disabled = false }
}
function openLanes(draft?: { code: string; server?: string; name: string }) {
  const invite = draft ?? roomInvite(new URLSearchParams(location.search))
  panel('多人联机', `
    <div class="join-layout">
      <section class="room-modes" aria-label="联机方式">
        <button type="button" id="peer-mode" aria-pressed="true">
          <svg aria-hidden="true" viewBox="0 0 32 32"><rect x="2" y="4" width="17" height="12" rx="2"/><path d="M10 16v4m-4 0h8M23 8h3v5M6 24v2h6"/><rect x="16" y="16" width="14" height="10" rx="2"/><path d="M23 26v3m-4 0h8"/></svg>
          <span>玩家直连 <b>P2P</b><small>局域网内直连，跨网时优先尝试 IPv6。</small></span>
        </button>
        <button type="button" id="server-mode" aria-pressed="false">
          <svg aria-hidden="true" viewBox="0 0 32 32"><rect x="4" y="4" width="24" height="9" rx="2"/><rect x="4" y="17" width="24" height="9" rx="2"/><path d="M9 8.5h1m4 0h1m-6 13h1m4 0h1M21 8.5h2m-2 13h2"/></svg>
          <span>独立服务器<small>连接指定服务器，房主离开后比赛可继续。</small></span>
        </button>
        <p id="room-note"></p>
      </section>
      <form id="join-form">
        <label class="field"><span>车手昵称</span><input id="driver-name" type="text" maxlength="20" value="${escape(preferences.name)}"></label>
        <label class="field" id="server-field" hidden><span>服务器地址</span><input id="server-address" type="text" inputmode="url" maxlength="512"
          placeholder="wss://game.example.com/ws" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
        <label class="field"><span>房间号<span class="invite-label">或邀请链接</span></span><input id="room-code" required placeholder="6 位房间号或邀请链接" aria-describedby="room-help" autocapitalize="characters" autocomplete="off" spellcheck="false" maxlength="2048"></label>
        <p id="room-help"></p>
        <div class="room-actions"><button id="create-room" class="secondary" type="button">创建房间 <span aria-hidden="true">+</span></button>
          <button class="primary" type="submit">加入房间 <span aria-hidden="true">→</span></button></div>
      </form>
    </div>`, 'lan')
  const address = $<HTMLInputElement>('server-address')
  const room = $<HTMLInputElement>('room-code')
  let dedicated = false
  function choose(server: boolean) {
    dedicated = server
    $('peer-mode').setAttribute('aria-pressed', String(!server))
    $('server-mode').setAttribute('aria-pressed', String(server))
    $('server-field').hidden = !server
    $('room-help').textContent = server ? '房间号仅同服有效。创建时可填 6 位字母或数字，留空随机生成。'
      : '创建时自动生成房间号，房主请保持页面在前台。'
    $('room-note').textContent = server ? '请只连接信任的服务器。支持域名、IPv4 和 [IPv6]:端口。'
      : '直连可能向对方透露公网 IP。请只和信任的玩家联机。'
    $('status').hidden = true
  }
  function fill(link: ReturnType<typeof roomInvite>) {
    room.value = link.code
    if (link.server !== undefined) address.value = link.server
    choose(link.server !== undefined)
  }
  try { address.value = localStorage.getItem(SERVER_ADDRESS_KEY) ?? '' } catch { /* private browsing */ }
  if (draft) $<HTMLInputElement>('driver-name').value = draft.name
  fill(invite)
  $('peer-mode').onclick = () => choose(false)
  $('server-mode').onclick = () => { choose(true); address.focus() }
  room.oninput = () => {
    if (!room.value.includes('://')) {
      if (/^[a-z0-9]{6}$/i.test(room.value)) room.value = room.value.toUpperCase()
      return
    }
    try {
      const link = roomInvite(new URL(room.value.trim()).searchParams)
      if (link.code) fill(link)
    } catch { /* incomplete URL */ }
  }
  dialog.scrollTop = 0
  const action = invite.code ? $('join-form').querySelector<HTMLButtonElement>('button[type=submit]') : $('create-room')
  action?.focus({ preventScroll: true })
  const joinForm = $<HTMLFormElement>('join-form')
  const open = async (kind: 'create' | 'join') => {
    void audio?.unlock().catch(console.warn)
    if (!await readyToPlay(joinForm)) return
    preferences.name = $<HTMLInputElement>('driver-name').value.trim() || '车手'
    save()
    const code = kind === 'join' || dedicated ? room.value.trim() : undefined
    const first = { kind, ...(code ? { code: code.toUpperCase() } : {}), name: preferences.name, color: preferences.color,
      victory: roomVictory() }
    try { connection.open(first, dedicated ? address.value : undefined) } catch (error) { status((error as Error).message) }
  }
  $('create-room').onclick = () => open('create')
  joinForm.onsubmit = event => {
    event.preventDefault()
    open('join')
  }
}
function drawInviteQr(link: string) {
  const qr = $<HTMLCanvasElement>('qr')
  void import('qrcode').then(module => module.toCanvas(qr, link, { scale: 6, margin: 4 })).then(() => {
    qr.style.removeProperty('width')
    qr.style.removeProperty('height')
  }).catch(console.warn)
}
function connectNameEditor() {
  const editor = $<HTMLDialogElement>('name-editor')
  const input = $<HTMLInputElement>('room-name')
  $('cancel-rename').onclick = () => editor.close()
  // A lobby update may have replaced the original button while the dialog was open.
  editor.onclose = () => {
    if (currentPanel === 'room' && !editor.open) $('edit-name')?.focus({ preventScroll: true })
  }
  $('rename-form').onsubmit = event => {
    event.preventDefault()
    const name = input.value.trim()
    if (!name || !connection.send({ kind: 'rename', name })) {
      input.setCustomValidity(name ? '连接暂不可用，请稍后重试' : '请输入车手昵称')
      input.reportValidity()
      input.setCustomValidity('')
      return
    }
    editor.close(name)
  }
}
function showLobby() {
  const code = connection.roomCode
  if (!lobby || !code) return
  const data = lobby
  const host = data.host === player
  const own = data.players.find(driver => driver.id === player)
  const active = document.activeElement as HTMLElement | null
  const focusedColor = active?.matches('input[name=color]')
  const focusedTeam = active?.dataset.player
  const fresh = currentPanel !== 'room' || $('room-roster')?.dataset.code !== code || !!$('match-form') !== host
  $('status').hidden = true
  if (fresh) {
    const server = connection.server
    const params = new URLSearchParams(server ? { server, room: code } : { peer: code })
    const invite = new URL('?' + params, siteRoot).href
    panel(server ? '独立服务器' : '联机房间', raceSetup({ ...data, rules: readRules(data.rules) },
      { code, invite, server, host, grouped: data.grouped }), 'room')
    connectNameEditor()
    drawInviteQr(invite)
    const copy = (id: string, text: string) => {
      const button = $(id), label = button.textContent
      let reset = 0
      button.onclick = async () => {
        try {
          await navigator.clipboard.writeText(text)
          button.textContent = '已复制'
          clearTimeout(reset)
          reset = window.setTimeout(() => { button.textContent = label }, 1800)
        } catch { window.prompt(label, text) }
      }
    }
    copy('copy', invite)
    copy('copy-code', code)
    if (host) {
      const form = $<HTMLFormElement>('match-form')
      offerBenchmarkPreset(form)
      connectMatchForm(form)
      const grouped = form.elements.namedItem('grouped') as HTMLInputElement
      grouped.onchange = () => connection.send({ kind: 'configure', grouped: grouped.checked })
      $('apply-room').onclick = () => {
        if (form.reportValidity()) connection.send({ kind: 'configure', ...readForm(form) })
      }
      form.onsubmit = event => { event.preventDefault(); connection.send({ kind: 'start', settings: readForm(form) }) }
    }
    dialog.scrollTop = 0
  }
  // Update the seats without replacing the host's unsaved controls, scroll
  // position or QR code when someone changes color or reconnects.
  const roster = $('room-roster')
  const scrollTop = roster.querySelector('.players')?.scrollTop ?? 0
  roster.innerHTML = roomRoster(data, player)
  if (scrollTop) roster.querySelector('.players')!.scrollTop = scrollTop
  const editName = $('edit-name')
  if (editName && own) {
    const editor = $<HTMLDialogElement>('name-editor')
    // Only persist a locally requested name once the room confirms it.
    if (editor.returnValue === own.name && preferences.name !== own.name) { preferences.name = own.name; save() }
    editName.onclick = () => {
      const input = $<HTMLInputElement>('room-name')
      input.value = own.name
      editor.showModal()
      input.select()
    }
    if (active?.id === 'edit-name') editName.focus({ preventScroll: true })
  }
  $('room-color').innerHTML = own ? colorPicker(own.color ?? own.team,
    data.players.filter(p => p.id !== player).map(p => p.color ?? p.team)) : ''
  connectColorPicker(color => { preferences.color = color; save(); connection.send({ kind: 'color', color }) })
  if (focusedColor) dialog.querySelector<HTMLInputElement>('input[name=color]:checked')?.focus({ preventScroll: true })
  for (const select of dialog.querySelectorAll<HTMLSelectElement>('[data-player]')) {
    select.onchange = () => connection.send({ kind: 'team', id: select.dataset.player, team: Number(select.value) })
    if (select.dataset.player === focusedTeam) select.focus({ preventScroll: true })
  }
  if (host) {
    const bots = dialog.querySelector<HTMLInputElement>('[name=bots]')!
    bots.max = String(8 - data.players.length)
    if (Number(bots.value) > Number(bots.max)) bots.value = bots.max
    bots.readOnly = data.players.length === 8
    updateStepLimits(bots)
  } else {
    const brief = $('guest-settings')
    const expanded = brief.querySelector('details')?.open ?? false
    brief.innerHTML = guestBrief({ ...data, rules: readRules(data.rules) })
    brief.querySelector('details')!.open = expanded
  }
  updateArenaPreview()
}
const connection = new Connection(message => {
  switch (message.kind) {
    case 'joined': {
      // Consume the invitation so a later room in this tab can resume on refresh.
      const url = new URL(location.href)
      if (url.searchParams.has('peer') || url.searchParams.has('server')) {
        for (const key of ['peer', 'room', 'server']) url.searchParams.delete(key)
        history.replaceState(history.state, '', url)
      }
      player = message.id
      lobby = message.lobby
      updateVictory()
      if (!lobby!.active) showLobby()
      break
    }
    case 'lobby': {
      const previousHost = lobby?.host
      lobby = message.lobby
      if (!lobby!.active) {
        pendingStart = undefined
        if (mode !== 'menu') returnToLobby(); else showLobby()
      } else if (previousHost !== player && lobby!.host === player) {
        if (currentPanel === 'result') result()
        else if (currentPanel === 'pause') pause()
      }
      break
    }
    case 'started': {
      const initial = message.frame as Frame
      if (message.restarted && mode === 'local' && !pendingStart) {
        restartView(initial)
        break
      }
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
      status(message.message)
      break
  }
}, message => {
  if (mode === 'local') {
    if (connection.reconnecting) {
      predicted = predictionAhead = lastDrivingInput = undefined
      pendingAbility = 0
      waitingInput = undefined
      inputQueue.length = 0
      controls.clear()
    }
    syncInputTimer()
    if (!dialog.open) return
  }
  status(message)
}, latency => {
  if (mode === 'local') metrics.rtts.add(latency)
})

function resetRoundView() {
  flash.clear(audio)
  audio?.trails?.silence()
  audio?.clearGrid()
  view?.arenaScene(arena)
  frame = undefined
  renderFrames.length = 0
  pendingTrails.length = 0
  remoteRenderTick = undefined
  cameraRider = undefined
  rearView = false
  crash = undefined
  controls.onSpectatorStep = undefined
  $('hud').classList.remove('spectating')
  predicted = undefined
  predictionAhead = lastDrivingInput = undefined
  predictionAt = 0
  pendingAbility = 0
  inputQueue = []
  seenEventId = 0
  waitingInput = undefined
  $('feed').textContent = ''
  $('teams').replaceChildren()
  lastHud = -Infinity
}
function restartView(initial: Frame) {
  controls.clear()
  centerLook()
  releaseBoard()
  resetRoundView()
  if (currentPanel === 'restart' || (mode === 'solo' && currentPanel === 'pause')) hidePanel()
  accept(initial)
}
function begin(next: 'solo' | 'local', arenaId: string, settings: Rules) {
  mode = next
  arena = arenaById(arenaId)
  rules = readRules(settings)
  minimumSpeed = rules.minimumSpeed / 3.6
  resetRoundView()
  metrics = new RaceMetrics()
  callbackCount = callbackSumMs = framesSkippedByCap = 0
  snapshotCount = snapshotSumMs = 0
  tailMarker = 0
  peakTails = observedRingStage = 0
  controls.seq = 0
  resultShown = false
  $('home').hidden = true
  $('hud').hidden = false
  wakeLock.setActive(true)
  $('race-map').textContent = arena.name
  hidePanel()
  void audio?.unlock().catch(console.warn)
}

const feedIcons = {
  trail: `<svg class="feed-bike" viewBox="0 0 66 26" aria-hidden="true">
    <path d="M0 11 11.5 10l-2.3 4.5L4 14zm3 6h6l.9 4L0 20z"/>
    <g fill="none" stroke="currentColor" stroke-width="3.8">
      <circle cx="19" cy="17" r="6.5"/><circle cx="57" cy="17" r="6.5"/>
    </g>
    <path d="M12 4Q17 2 24 5c9 5 10-8 22 0l-2-4q8 0 13 6C49 7 45 14 47 21l-4 2H28C32 11 21 7 16 7Z"/>
    <path fill="#061223" d="M26 8q8 3 18-1l-8 9h-4z"/>
    <path fill="white" d="M30 21c8-4 11-13 20-14-6 4-6 10-10 14zM14 4q3-1 8 1l2 2-8-1z"/>
    <path fill="none" stroke="white" stroke-width="1.1" d="M13 17a6 6 0 0 1 9-5.2M51 17a6 6 0 0 1 9-5.2"/>
  </svg>`,
  outside: '<svg viewBox="0 0 22 20" aria-hidden="true"><path d="M11 2H2v16h9v-3H5V5h6zm-3 6.5h7V5l7 5-7 5v-3.5H8z"/></svg>',
  stall: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12 0 2 12h7l-2 8L18 7h-7z"/></svg>',
  disconnect: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 5l3-3 5 5 5-5 3 3-5 5 5 5-3 3-5-5-5 5-3-3 5-5z"/></svg>',
}
function feedSkull(airborne = false) {
  const wing = 'M-.5 6Q-3 2-11 1T-24-6Q-24 2-14 5l8 2.5L-21 5q3 7 15 6.5L-16 13Q-12 17-4 15l-6 3Q-3 21 2 17Q-1.5 14-.5 6Z'
  return `<svg class="feed-skull${airborne ? ' winged' : ''}" viewBox="${airborne ? '-24 -7 68 29' : '0 0 20 22'}" aria-hidden="true">
    ${airborne ? `<path d="${wing}"/><path transform="translate(20 0) scale(-1 1)" d="${wing}"/>` : ''}
    <path fill-rule="evenodd" d="M1 10a9 9 0 0 1 18 0v4l-3.5 2-1 5H12v-3h-1v3H9v-3H8v3H5.5l-1-5L1 14zm3-2v3a2 2 0 0 0 4-1zm12 0-4 2a2 2 0 0 0 4 1zm-6 4-1.6 3h3.2z"/>
  </svg>`
}
const feedReasons = { trail: '撞上光墙', outside: '出圈淘汰', stall: '低速自毁', disconnect: '离开比赛' }
function showElimination(event: Elimination, riders: Rider[]) {
  const victim = riders.find(rider => rider.id === event.victim)
  const killer = riders.find(rider => rider.id === event.killer)
  const victimName = victim?.name ?? '车手'
  const entry = document.createElement('div')
  entry.className = 'feed-entry'
  if (event.victim === player) entry.classList.add('feed-death')
  else if (event.killer === player) entry.classList.add('feed-kill')
  const name = (text: string, color: number) => `<bdi style="--rider:${COLORS[color % COLORS.length]}">${escape(text)}</bdi>`
  if (killer) entry.style.setProperty('--bike', COLORS[killer.color ?? killer.team])
  entry.innerHTML = (killer ? name(killer.name, killer.color ?? killer.team) : '')
    + feedIcons[event.reason] + (killer ? feedSkull(event.airborne) : '')
    + name(victimName, event.color ?? victim?.color ?? event.team)
  entry.setAttribute('aria-label', killer ? `${killer.name} ${event.airborne ? '用空中光墙' : ''}击败 ${victimName}` : `${victimName} ${feedReasons[event.reason]}`)
  const feed = $('feed')
  feed.append(entry)
  while (feed.childElementCount > 3) feed.firstElementChild?.remove()
  window.setTimeout(() => entry.remove(), 4000)
}

function accept(next: Frame, joining = false) {
  if (frame && next.tick < frame.tick && !joining) return
  // A final worker snapshot may already be in transit when pause is pressed.
  if (mode === 'solo' && dialog.open) heldFrame = false
  if (joining) audio?.trails?.silence()
  const visible = canPresent()
  const seconds = startCountdown(next)
  const digitChanged = seconds !== startCountdown(frame) || (seconds > 0 && frame?.round !== next.round)
  if (visible) {
    if (next.phase === 'countdown') audio?.trails?.ready()
    const wasCounting = frame?.phase === 'countdown' && frame.round === next.round
    if (wasCounting && next.phase === 'playing') audio?.cue('go')
    else if (!joining && next.suddenDeath && !frame?.suddenDeath) audio?.cue('sudden')
  }
  if (frame && next.round !== frame.round) {
    if (currentPanel === 'restart') {
      pause()
      status('上一局已结束，未重新开始。')
    }
    if (currentPanel === 'pause') $('pause-round').textContent = String(next.round)
    predicted = undefined
    inputQueue = []
    pendingAbility = 0
  }
  const previousRiders = frame?.round === next.round ? frame.riders : undefined
  const stepSeconds = frame ? (next.tick - frame.tick) / TICK_HZ : 0
  if (joining || next.round !== frame?.round || next.phase !== frame.phase) {
    renderFrames.length = 0
    remoteRenderTick = undefined
  }
  if (renderFrames.at(-1)?.tick !== next.tick) renderFrames.push(next)
  if (renderFrames.length > Math.max(8, Math.ceil(SNAPSHOT_HZ * .15))) renderFrames.shift()
  const arrivedAt = performance.now()
  const snapshotInterval = arrivedAt - received
  if (!joining && visible && frame?.phase === 'playing' && next.phase === 'playing'
      && next.tick > frame.tick && snapshotInterval > 0 && snapshotInterval < 1000) {
    snapshotCount++
    snapshotSumMs += snapshotInterval
  }
  const phaseChanged = frame?.phase !== next.phase
  const musicChanged = phaseChanged || frame?.suddenDeath !== next.suddenDeath
  const warning = suddenDeathCountdown(next, rules)
  const warningChanged = warning && (!frame || frame.round !== next.round || warning !== suddenDeathCountdown(frame, rules))
  if (!previousRiders || next.phase === 'countdown' || joining) flash.clear(audio)
  // Read the last displayed camera and meshes before applying removals. The
  // host can send the same event in multiple snapshots, even after a crash.
  if (visible && !joining && frame && next.flashes) {
    for (const event of next.flashes) {
      if (event.tick <= frame.tick) continue
      audio?.detonate()
      const hit = exposure(event, player, id => !!view?.canSeeRider(id))
      if (hit) flash.hit(event.tick, hit, audio)
      view?.effects.skill({ ...event.position, yaw: 0 }, 'flash')
    }
  }
  frame = next
  received = arrivedAt
  if (next.full) pendingTrails.length = 0
  view?.trailUpdate([], next.removedThrough, next.full, next.removedOwners)
  for (const trail of next.trails) pendingTrails.push(trail)
  if (!visible) presentTrails(next.tick - presentationDelay())
  tailMarker = Math.max(tailMarker, next.trailCursor ?? next.trails.at(-1)?.id ?? 0)
  peakTails = Math.max(peakTails, next.activeTrails ?? tailMarker - next.removedThrough)
  observedRingStage = Math.max(observedRingStage, next.ringStage)
  let usedBySelf = false
  if (previousRiders && !joining && visible) {
    for (let i = 0; i < next.riders.length; i++) {
      const rider = next.riders[i]
      const use = rider.skill?.lastUse
      if (!use || !rider.alive) continue
      const previous = previousRiders[i]?.id === rider.id ? previousRiders[i] : previousRiders.find(r => r.id === rider.id)
      if (use.seq <= (previous?.skill?.lastUse?.seq ?? 0)) continue
      if (use.kind !== 'flash') view?.effects.skill(rider, use.kind)
      if (rider.id === player) {
        usedBySelf = true
        if (use.kind !== 'flash') audio?.cue(use.kind)
      }
    }
  }
  const self = next.riders.find(r => r.id === player)
  const lastSelf = previousRiders?.find(r => r.id === player)
  if (phaseChanged || joining || !previousRiders) {
    lastHud = -Infinity
    $('round-result').innerHTML = next.phase === 'break'
      ? roundBanner(next, self, next.winner === null ? '' : teamLabel(next.winner, next.riders)) : ''
  }
  if (musicChanged || joining || self?.alive !== lastSelf?.alive) syncAudio()
  if (visible && next.phase === 'countdown') audio?.scheduleGrid(next.phaseLeft)
  if (visible && next.phase === 'playing' && rules.shrinking && !next.suddenDeath) {
    audio?.scheduleSuddenCountdown(suddenDeathStart(rules) - next.time, phaseChanged && !joining)
  }
  const watching = !!self && !self.alive
  const spectatorChanged = watching !== controls.spectating
  if (spectatorChanged) {
    controls.onSpectatorStep = watching ? stepSpectator : undefined
    $('hud').classList.toggle('spectating', watching)
    if (watching) controls.clear()
    lastHud = -Infinity
  }
  if (joining || self?.alive) crash = undefined
  if (self) {
    if (!self.alive || (self.skill?.usedSeq ?? 0) >= pendingAbility) pendingAbility = 0
    if (!joining && visible && lastSelf && next.phase === 'playing') {
      audio?.feedback(lastSelf, self, stepSeconds, usedBySelf)
    }
    if (!joining && visible && self.alive && self.skill?.held) {
      const { held } = self.skill
      // A jump can immediately collect another ball, even of the same type.
      if (usedBySelf || held !== lastSelf?.skill?.held) {
        audio?.cue(held === 'jump' ? 'pickupJump' : 'pickupBoost', usedBySelf ? .12 : 0)
      }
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
    if (joining || !visible || next.tick - event.tick > TICK_HZ * 2) continue
    showElimination(event, next.riders)
    if (event.reason !== 'disconnect') {
      if (event.victim === player && !self?.alive) crash = event
      view?.explode(event, event.victim === player)
      const listener = next.riders.find(r => r.id === cameraRider) ?? self
      const hit = event.position
      const distance = listener ? Math.hypot(hit.x - listener.x, hit.y - listener.y, hit.z - listener.z) : 0
      audio?.explode(event.victim === player, distance, event.victim)
    }
  }
  if (visible && (digitChanged || warningChanged || (phaseChanged && next.phase === 'countdown') || (musicChanged && next.suddenDeath))) {
    // Don't delay a changed digit until the next throttled 3D frame.
    lastHud = -Infinity
    renderHud(arrivedAt, next.riders.find(r => r.id === cameraRider) ?? self, next.riders)
  }
  if (next.phase === 'finished' && !resultShown) result()
  if (phaseChanged || spectatorChanged) syncInputTimer()
}
function teardown() {
  flash.clear(audio)
  audio?.trails?.silence()
  releaseBoard()
  releaseLookInput()
  centerLook()
  pendingStart = undefined
  mode = 'menu'
  wakeLock.setActive(false)
  worker?.terminate()
  worker = undefined
  soloMatch = undefined
  frame = undefined
  renderFrames.length = 0
  pendingTrails.length = 0
  remoteRenderTick = undefined
  if (controls.editing) setTouchLayout(false)
  else controls.clear()
  $('home').hidden = false
  $('hud').hidden = true
  view?.arenaScene(ARENAS[0])
  syncAudio()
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
function restartRound() {
  if (!frame || frame.phase === 'finished' || graphicsLost) return
  const round = frame.round
  if (mode === 'solo') {
    worker?.postMessage({ kind: 'restart', round })
    return
  }
  if (mode !== 'local' || lobby?.host !== player) return
  panel('重新开始第 ' + round + ' 局？', `
    <div class="match-caption">全房间将从起点重新倒计时。本局成绩清零，保留之前各局的成绩。</div>
    <div class="actions">
      <button type="button" id="cancel-restart" class="secondary">取消</button>
      <button type="button" id="confirm-restart" class="primary">确认重开</button>
    </div>`, 'restart')
  $('cancel-restart').onclick = closePanel
  $('cancel-restart').focus({ preventScroll: true })
  $('confirm-restart').onclick = () => {
    if (connection.reconnecting) { status('正在重连，请稍后重试'); return }
    connection.send({ kind: 'restart', round })
  }
}
function pause() {
  if (mode === 'menu') return
  const canRestart = mode === 'solo' || lobby?.host === player
  panel(mode === 'solo' ? '比赛暂停' : '比赛菜单', `
    <div class="match-caption">${escape(arena.name)} · 第 <span id="pause-round">${Number(frame?.round ?? 1)}</span> / ${rules.rounds} 局${mode === 'local' ? ' · 联机比赛继续进行' : ''}</div>
    <div class="actions">
    <button id="continue" type="button" class="primary">继续比赛</button>
    ${canRestart ? '<button id="restart-round" type="button" class="secondary">重新开始</button>' : ''}
    <button id="race-config" type="button" class="secondary">设置</button>
    <button id="quit" type="button" class="quiet">${mode === 'local' && !connection.server && lobby?.host === player ? '解散房间' : '离开比赛'}</button></div>
    <div class="pause-tools"><button id="pause-board" type="button" class="secondary">战况</button>
      <button id="pause-report" type="button" class="secondary">下载性能记录</button></div>`, 'pause')
  if (!awakeButton.hidden) $('pause-report').after(awakeButton)
  updateTouch()
  $('continue').onclick = hidePanel
  if (canRestart) $('restart-round').onclick = restartRound
  $('continue').focus({ preventScroll: true })
  $('pause-board').onclick = () => {
    panel('本场战况', '<div id="menu-board"></div><button type="button" class="secondary" id="board-back">← 返回</button>', 'standings')
    updateBoard()
    $('board-back').onclick = closePanel
    $('board-back').focus({ preventScroll: true })
    dialog.scrollTop = 0
  }
  $('pause-report').onclick = downloadReport
  $('race-config').onclick = () => { settingsBack = true; showSettings() }
  $('quit').onclick = home
  if (graphicsLost) graphicsStatus()
}
function graphicsStatus() {
  if (currentPanel === 'pause' && $('restart-round')) $<HTMLButtonElement>('restart-round').disabled = graphicsLost
  if (currentPanel === 'pause' && mode === 'solo') {
    $<HTMLButtonElement>('continue').disabled = graphicsLost
    status(graphicsLost ? '正在恢复画面，比赛已暂停' : '画面已恢复，可以继续比赛')
  } else {
    toast(graphicsLost ? (mode === 'local' ? '正在恢复画面，联机比赛继续进行' : '正在恢复画面') : '画面已恢复')
  }
}
function setGraphicsLost(lost: boolean) {
  if (graphicsLost === lost) return
  graphicsLost = lost
  previousRender = previousAnimation = 0
  waitingInput = undefined
  // A room keeps receiving authoritative snapshots while its canvas is unavailable.
  if (lost && mode === 'solo' && !dialog.open && !controls.editing) { pause(); return }
  if (lost) {
    releaseBoard()
    controls.clear()
    controls.releaseGamepad()
    releaseLookInput()
  }
  updateTouch()
  syncRacingActivity()
  graphicsStatus()
}
function togglePause() {
  if (currentPanel === 'pause' || currentPanel === 'standings' || currentPanel === 'restart') closePanel()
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
  const title = frame.winner === null ? '比赛平局' : teamLabel(frame.winner, frame.riders) + ' 获胜'
  const host = mode === 'local' && lobby?.host === player
  const restart = mode === 'solo' ? soloMatch : undefined
  const grouped = !!lobby?.grouped
  panel(title, `<div class="match-caption">${escape(arena.name)} · ${grouped ? '组队对战' : '自由混战'} · 共 ${Number(frame.round)} 局</div>
    ${scoreTable(frame, player, grouped)}
    <div class="actions">
      ${restart || host ? `<button id="rematch" type="button" class="primary">${restart ? '再来一场' : '返回房间'}</button>`
        : '<span class="guest-wait">等待房主返回房间</span>'}
      ${restart ? '<button id="change-match" type="button" class="secondary">调整规则</button>' : ''}
      <button id="result-report" type="button" class="secondary">下载性能记录</button>
      <button id="back-home" type="button" class="quiet">${host && !connection.server ? '解散房间' : '返回主菜单'}</button>
    </div>`, 'result')
  updateTouch()
  dialog.scrollTop = 0
  $('back-home').onclick = home
  $('result-report').onclick = downloadReport
  if (restart) $('change-match').onclick = () => { teardown(); setupSolo() }
  if (restart || host) {
    $('rematch').onclick = () => {
      if (restart) void solo(restart)
      else connection.send({ kind: 'reset' })
    }
    $('rematch').focus({ preventScroll: true })
  }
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
let fallbackSteering: 'joystick' | 'drag' = 'joystick'
function enableGyro() {
  if (preferences.touchMode !== 'gyro') fallbackSteering = preferences.touchMode
  preferences.touchMode = 'gyro'
  void gyro.enable()
}
function gyroChanged(error?: string) {
  if (error) preferences.touchMode = fallbackSteering
  if (!gyro.pending) save()
  controls.refreshTouchMode()
  refreshGyro(error)
  if (error && (currentPanel !== 'settings' || openTab !== 'touch')) status(error + '，已恢复触控转向')
}
function refreshGyro(error?: string) {
  const button = $<HTMLButtonElement>('gyro')
  if (!button) return
  const field = $('preferences').querySelector<HTMLSelectElement>('[name=touchMode]')!
  field.value = preferences.touchMode
  button.disabled = gyro.pending
  button.textContent = gyro.pending ? '正在启用…' : gyro.ready ? '校准当前握姿' : '启用并校准陀螺仪'
  $('gyro-meter').hidden = !gyro.ready
  $('gyro-note').textContent = error ? error + '，已恢复触控转向'
    : gyro.isIPad ? '校准时请横握 iPad，抬起屏幕朝向自己，左右两侧保持等高'
    : gyro.pending ? '请横握设备并保持平稳'
    : gyro.ready ? '左右倾斜设备预览转向，保持自然握姿可重新校准'
    : '横握设备，启用时将当前角度设为直行'
}
function showSettings(incoming?: string) {
  const active = document.activeElement as HTMLElement | null
  const tab = active?.getAttribute('data-tab')
  const name = active?.getAttribute('name')
  const scrollTop = currentPanel === 'settings' ? dialog.scrollTop : 0
  cancelBind()
  panel('设置', settings(preferences, openTab), 'settings')
  if (tab) $('panel-content').querySelector<HTMLElement>(`[data-tab="${openTab}"]`)?.focus({ preventScroll: true })
  if (name) $('preferences').querySelector<HTMLElement>(`[name="${CSS.escape(name)}"]`)?.focus({ preventScroll: true })
  dialog.scrollTop = scrollTop
  updateTouch()
  $('panel-content').querySelectorAll<HTMLButtonElement>('[data-tab]').forEach(button => {
    button.onclick = () => {
      if (openTab === button.dataset.tab) return
      openTab = button.dataset.tab as typeof openTab
      dialog.scrollTop = 0
      showSettings()
    }
  })
  const form = $<HTMLFormElement>('preferences')
  if (openTab === 'music') {
    closeSettings = musicSettings(form, preferences, victory => {
      save()
      if (victory) updateVictory()
      syncAudio()
    }, incoming)
    return
  }
  closeSettings = bindDisplay(status)
  refreshPadOptions()
  refreshGyro()
  form.oninput = event => {
    const field = event.target as HTMLInputElement | HTMLSelectElement
    if (!field.name || !field.validity.valid) return
    const name = field.name
    const bool = () => (field as HTMLInputElement).checked
    const number = () => Number(field.value)
    const output = field.parentElement?.querySelector('output')
    if (output) {
      output.textContent = sliderText(name, number())
      if (field instanceof HTMLInputElement && field.type === 'range') {
        field.style.setProperty('--range-fill', (number() - Number(field.min)) / (Number(field.max) - Number(field.min)) * 100 + '%')
      }
    }
    if (Object.hasOwn(VOLUMES, name)) {
      preferences[name as keyof typeof VOLUMES] = number()
      audio?.mix()
      save()
      return
    }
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
    else if (name === 'hdr') preferences.graphics.hdr = field.value === 'off' ? 'off' : 'auto'
    else if (name === 'fps' || name === 'scale') {
      if (field.value === '') return
      preferences.graphics[name] = number()
      if (name === 'scale') markCustom()
    } else if (name === 'bloom' || name === 'shadows' || name === 'particles' || name === 'dynamic' || name === 'shake' || name === 'reduceFlash') {
      preferences.graphics[name] = bool()
      if (['bloom', 'shadows', 'particles', 'dynamic'].includes(name)) markCustom()
    } else if (name === 'auto') preferences.auto = bool()
    else if (name === 'deadzone' || name === 'mouseSensitivity' || name === 'padLookSensitivity' || name === 'touchLookSensitivity'
      || name === 'opacity' || name === 'gyroSensitivity' || name === 'gyroDeadzone' || name === 'dragSensitivity') preferences[name] = number()
    else if (name === 'touchMode') {
      if (field.value === 'gyro') { enableGyro(); return }
      gyro.stop()
      preferences.touchMode = field.value as Preferences['touchMode']
      refreshGyro()
    } else if (name.startsWith('size-')) preferences.positions[name.slice(5) as TouchAction].size = number()
    save()
    if (openTab === 'graphics') {
      heldFrame = false
      view?.apply(viewSettings())
      const label = form.querySelector('[name=scale]')?.parentElement?.querySelector('span')
      if (label) label.textContent = preferences.graphics.dynamic ? '渲染比例上限' : '渲染比例'
      refreshDisplay()
    }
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
  if ($('gyro')) $('gyro').onclick = enableGyro
  if ($('layout')) $('layout').onclick = () => {
    setTouchLayout(true)
    hidePanel()
  }
}
function closePanel() {
  const sub = dialog.querySelector<HTMLDialogElement>('dialog[open]')
  if (sub) { sub.close(); return }
  if (currentPanel === 'restart') { pause(); $('restart-round')?.focus({ preventScroll: true }); return }
  if (currentPanel === 'standings') { pause(); $('pause-board').focus({ preventScroll: true }); return }
  if (currentPanel === 'lan') connection.close()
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
  if (map.bowlDepth) {
    const radius = map.half * scale
    const shade = ctx.createRadialGradient(center, center, 0, center, center, radius)
    shade.addColorStop(0, '#030508')
    const flat = (map.bowlFlat ?? 0) / map.half
    shade.addColorStop(flat, '#030508')
    shade.addColorStop(flat + (1 - flat) * .72, '#0b1620')
    shade.addColorStop(1, '#173443')
    ctx.fillStyle = shade
    for (let i = 6; i >= 0; i--) {
      ctx.beginPath()
      ctx.arc(center, center, radius * (flat + (1 - flat) * Math.sin(i * Math.PI / 12)), 0, Math.PI * 2)
      if (i === 6) ctx.fill()
      ctx.strokeStyle = i === 6 ? '#55e1ef' : i === 0 ? '#397e92' : '#204354'
      ctx.stroke()
    }
    return
  }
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
const radarSize = 168, radarRadius = radarSize / 2 - 8
function radarLayer(id: 'radar-map' | 'radar-focus') {
  const ctx = $<HTMLCanvasElement>(id).getContext('2d')
  if (!ctx) return
  ctx.setTransform(2, 0, 0, 2, 0, 0)
  ctx.clearRect(0, 0, radarSize, radarSize)
  ctx.beginPath()
  if (arena.bowlDepth) ctx.arc(radarSize / 2, radarSize / 2, radarRadius, 0, Math.PI * 2)
  else ctx.rect(8, 8, radarRadius * 2, radarRadius * 2)
  return ctx
}
function drawRadarMap(frame: Frame, riders: Rider[], target: Rider | undefined, scale: number) {
  const ctx = radarLayer('radar-map')
  if (!ctx) return
  const center = radarSize / 2
  ctx.fillStyle = 'rgba(4, 13, 25, .84)'
  ctx.strokeStyle = '#87bfd685'
  ctx.save()
  ctx.fill()
  ctx.stroke()
  ctx.clip()
  ctx.beginPath()
  for (let i = 1; i < 6; i++) {
    const p = 8 + i * radarRadius * 2 / 6
    ctx.moveTo(8, p); ctx.lineTo(radarSize - 8, p)
    ctx.moveTo(p, 8); ctx.lineTo(p, radarSize - 8)
  }
  ctx.strokeStyle = '#699ab121'
  ctx.stroke()
  drawArenaFeatures(ctx, arena, center, scale)
  ctx.save()
  ctx.translate(center, center)
  ctx.scale(scale, -scale)
  ctx.lineWidth = 1.6 / scale
  ctx.lineCap = 'round'
  view?.drawRadarTrails(ctx, target, rules.friendlyFire)
  ctx.restore()
  if (frame.ring < arena.ring) {
    const x = center + arena.center.x * scale, y = center - arena.center.z * scale
    const radius = frame.ring * scale
    ctx.fillStyle = '#244d9280'
    ctx.beginPath()
    ctx.rect(8, 8, radarRadius * 2, radarRadius * 2)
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
  for (const ball of frame.skillBalls ?? []) {
    const spawn = arena.pickupSpawns?.find(item => item.id === ball.id)
    if (!spawn) continue
    const x = center + spawn.position.x * scale, y = center - spawn.position.z * scale
    ctx.fillStyle = SKILL_BALL.types[ball.skill].color
    ctx.strokeStyle = '#08131e'
    ctx.beginPath()
    ctx.moveTo(x, y - 4); ctx.lineTo(x + 3, y); ctx.lineTo(x, y + 4); ctx.lineTo(x - 3, y)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()
  }
  for (const r of riders) {
    if (!r.alive || r.id === target?.id) continue
    ctx.save()
    ctx.translate(center + r.x * scale, center - r.z * scale)
    if (r.team === target?.team) {
      ctx.beginPath()
      ctx.moveTo(-4, -10); ctx.lineTo(0, -8); ctx.lineTo(4, -10)
      ctx.lineWidth = 4
      ctx.strokeStyle = '#041021'
      ctx.stroke()
      ctx.lineWidth = 2.3
      ctx.strokeStyle = '#bbfcff'
      ctx.stroke()
      ctx.lineWidth = 1
    }
    ctx.rotate(r.yaw)
    ctx.fillStyle = COLORS[r.color ?? r.team]
    ctx.strokeStyle = '#08131e'
    ctx.beginPath()
    ctx.moveTo(0, -5.5); ctx.lineTo(3.8, 3.5); ctx.lineTo(0, 2); ctx.lineTo(-3.8, 3.5)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()
    ctx.restore()
  }
  ctx.restore()
}
function radar(frame: Frame, riders: Rider[], target: Rider | undefined) {
  const center = radarSize / 2, scale = radarRadius / arena.half
  // Keep the last visible map, including trails, through the entire flash and any extensions.
  if (!radarFrozen) drawRadarMap(frame, riders, target, scale)
  const ctx = radarLayer('radar-focus')
  if (!ctx) return
  // A crash can switch the camera to another rider before the flash expires.
  if (radarFrozen && target?.id !== player) return
  if (target?.alive) {
    ctx.save()
    ctx.clip()
    ctx.translate(center + target.x * scale, center - target.z * scale)
    ctx.rotate(view?.camera.rotation.y ?? target.yaw)
    const sight = ctx.createRadialGradient(0, 0, 3, 0, 0, 38)
    sight.addColorStop(0, '#e4faff54')
    sight.addColorStop(1, '#e4faff00')
    ctx.fillStyle = sight
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.lineTo(-29, -29)
    ctx.lineTo(29, -29)
    ctx.fill()
    ctx.restore()
    ctx.save()
    ctx.translate(center + target.x * scale, center - target.z * scale)
    ctx.rotate(target.yaw)
    ctx.beginPath()
    ctx.moveTo(0, -7.5)
    ctx.lineTo(5.4, 5.2)
    ctx.lineTo(0, 2.6)
    ctx.lineTo(-5.4, 5.2)
    ctx.closePath()
    ctx.lineJoin = 'round'
    ctx.lineWidth = 3
    ctx.strokeStyle = '#031222'
    ctx.stroke()
    ctx.lineWidth = 1.35
    ctx.strokeStyle = '#ffffff'
    ctx.fillStyle = COLORS[target.color ?? target.team]
    ctx.fill()
    ctx.stroke()
    ctx.restore()
  }
}
function hudText(element: Element, text: string) {
  if (element.textContent !== text) element.textContent = text
}
function updateBoard() {
  if (!frame) return
  const inMenu = currentPanel === 'standings'
  const caption = `第 ${frame.round} / ${rules.rounds} 局${mode === 'local' && inMenu ? ' · 联机比赛继续进行' : ''}`
  const html = `<div class="match-caption">${escape(caption)}</div>${liveTable(frame, player, lobby)}`
  if (lastBoard === html) return
  const host = inMenu ? $('menu-board') : liveBoard
  host.innerHTML = html
  lastBoard = html
}
function holdBoard(source: 'Tab' | number) {
  if (boardHold !== undefined || !controls.enabled || !frame || document.hidden) return
  boardHold = source
  lastBoard = ''
  updateBoard()
  liveBoard.hidden = false
}
function releaseBoard(source?: 'Tab' | number) {
  if (source !== undefined && source !== boardHold) return
  boardHold = undefined
  lastBoard = ''
  liveBoard.hidden = true
}
function updateTeams(riders: Rider[], target?: Rider) {
  const teams = $('teams')
  while (teams.childElementCount > riders.length) teams.lastElementChild!.remove()
  for (const [index, r] of riders.entries()) {
    let tag = teams.children[index] as HTMLElement | undefined
    if (!tag || tag.dataset.rider !== r.id) {
      const item = document.createElement('div')
      item.dataset.rider = r.id
      item.className = 'team' + (r.id === player ? ' self' : '')
      item.style.setProperty('--team', COLORS[r.color ?? r.team])
      item.innerHTML = '<i></i><span></span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 14 2 8C-2 3 4-1 8 3c4-4 10 0 6 5Z"/></svg><b></b>'
      if (lobby?.grouped) item.dataset.squad = String(r.team + 1)
      item.children[1].textContent = r.name
      if (tag) tag.replaceWith(item)
      else teams.append(item)
      tag = item
    }
    tag.classList.toggle('eliminated', !r.alive && !r.lives)
    tag.classList.toggle('watched', controls.spectating && r.alive && r.id === cameraRider)
    tag.classList.toggle('ally', target?.team === r.team && r.id !== target.id && r.id !== player)
    tag.classList.toggle('reviving', !r.alive && r.lives > 0)
    tag.classList.toggle('offline', !!lobby?.players.find(p => p.id === r.id)?.offline)
    hudText(tag.lastElementChild!, String(r.lives))
  }
}
function actionHint(action: 'throttle' | 'skill') {
  if (getPad(preferences.padDevice)) return padLabel(preferences.pad[action])
  if (touchDevice()) return action === 'skill' ? '技能' : '油门'
  return keyLabel(preferences.keys[action][0])
}
function renderHud(now: number, target: Rider | undefined, riders: Rider[]) {
  if (!frame) return
  const blinded = flash.blindedAt(frame.tick)
  if (now - lastHud < 90 && blinded === radarFrozen) return
  radarFrozen = blinded
  lastHud = now
  const own = frame.riders.find(r => r.id === player)
  const suddenDeath = frame.phase === 'playing' && (frame.suddenDeath === true || (frame.ringStage === 2 && frame.ring <= 0))
  hudText($('round'), '第 ' + frame.round + ' / ' + rules.rounds + ' 局'
    + (suddenDeath ? ' · 突然死亡' : frame.ringStage ? ' · 缩圈 ' + frame.ringStage : ''))
  $('round').classList.toggle('sudden-death', suddenDeath)
  const deathCountdown = $('sudden-death-countdown')
  const secondsToSuddenDeath = suddenDeathStart(rules) - frame.time
  const suddenCountdown = suddenDeathCountdown(frame, rules)
  const showSuddenDeathNotice = suddenDeath && secondsToSuddenDeath > -3
  deathCountdown.hidden = frame.phase !== 'playing' || !rules.shrinking || suddenDeath
    || suddenCountdown > 0 || secondsToSuddenDeath <= 0 || secondsToSuddenDeath > 10
  if (!deathCountdown.hidden) deathCountdown.textContent = '突然死亡 · ' + Math.ceil(secondsToSuddenDeath) + ' 秒后'
  updateTeams(frame.riders, target)
  if (boardHold !== undefined || currentPanel === 'standings') updateBoard()
  $('instruments').hidden = !target
  const spectator = $('spectator')
  spectator.hidden = !!own?.alive || !target
  if (!spectator.hidden && target) {
    hudText($('vehicle-label'), target.name)
    spectator.classList.toggle('switchable', controls.spectating && riders.some(r => r.alive && r.id !== target.id))
  }
  const accent = COLORS[target?.color ?? target?.team ?? 0]
  if ($('hud').style.getPropertyValue('--accent') !== accent) $('hud').style.setProperty('--accent', accent)
  const speed = String(Math.round((target?.speed ?? 0) * 3.6))
  if ($('speed').textContent !== speed || !$('speed').hasAttribute('data-pad')) {
    $('speed').dataset.pad = '0'.repeat(Math.max(0, 3 - speed.length))
    $('speed').textContent = speed
  }
  const motor = target && (target.powertrain ?? startPowertrain(target.speed))
  hudText($('gear'), motor ? String(motor.gear) : '—')
  hudText($('rpm'), motor ? Math.round(motor.rpm / 50) * 50 + ' RPM' : '— RPM')
  const protectedFor = target ? Math.max(0, (target.protectedUntil - frame.tick) / TICK_HZ) : 0
  hudText($('vehicle-state'), !target ? '' : frame.phase === 'break' && own?.alive ? '自由驾驶 · ' + Math.ceil(frame.phaseLeft * 2) / 2 + ' 秒'
    : protectedFor > 0 && frame.phase === 'playing' ? '保护 ' + protectedFor.toFixed(1) + ' s'
    : !target.grounded ? '腾空' : preferences.auto && own?.alive ? '自动加速' : '')
  $('engine-readout').dataset.shift = String(Math.sign(motor?.shift ?? 0))
  const bar = $('rpm-bar')
  bar.style.transform = 'scaleX(' + clamp((motor?.rpm ?? 0) / POWERTRAIN.redline, 0, 1) + ')'
  bar.classList.toggle('redline', (motor?.rpm ?? 0) >= POWERTRAIN.fullLoadUpshift * .94)
  const skillHud = $('skill-status')
  const touchSkill = $('touch').querySelector<HTMLButtonElement>('.touch-skill')
  const held = own?.alive ? own.skill?.held : undefined
  const skill = held && SKILL_BALL.types[held]
  const ready = !!held && (held === 'flash' || !!own?.grounded)
  skillHud.hidden = !skill
  if (skill) {
    skillHud.style.setProperty('--skill-color', skill.color)
    skillHud.dataset.kind = held
    hudText(skillHud.querySelector('b')!, skill.label)
    skillHud.classList.toggle('airborne', !ready)
    hudText(skillHud.querySelector('span')!, ready ? actionHint('skill') : '落地后可用')
  }
  if (touchSkill) {
    touchSkill.dataset.ready = String(ready)
    if (skill) touchSkill.style.setProperty('--skill-color', skill.color)
  }
  const outsideWarning = $('out')
  outsideWarning.hidden = true
  if (own?.alive && frame.phase === 'playing' && (own.out || frame.ringStage)) {
    const dx = arena.center.x - own.x, dz = arena.center.z - own.z
    const distance = Math.hypot(dx, dz)
    const closing = frame.ringStage === 2 ? rules.shrinkSpeed
      : !suddenDeath && rules.shrinkDuration ? (arena.ring - arena.target) / rules.shrinkDuration : 0
    const approach = closing - (dx * own.vx + dz * own.vz) / Math.max(distance, .01)
    const approaching = approach > 0 && frame.ring - distance < approach * .7
    if (own.out || approaching) {
      const offDeck = arena.bowlDepth && Math.hypot(own.x, own.z) > arena.half
      const warning = offDeck ? '飞出场地' : own.out ? '离开安全区' : '接近安全区边缘'
      outsideWarning.hidden = false
      outsideWarning.classList.toggle('return', frame.ring > 0)
      outsideWarning.style.setProperty('--bearing', (Math.atan2(dx, dz) - (view?.camera.rotation.y ?? own.yaw)) + 'rad')
      outsideWarning.textContent = !own.out || suddenDeath ? warning
        : warning + ' · ' + Math.max(0, rules.outsideTime - own.out / TICK_HZ).toFixed(1) + ' 秒'
    }
  }
  let notice = '', hint = ''
  let respawnSeconds = 0
  let lowSpeed = false
  const showSuddenCountdown = suddenCountdown > 0 && !(mode === 'local' && connection.reconnecting)
  if (mode === 'local' && connection.reconnecting) {
    notice = '正在重连'
    hint = `席位保留 · ${connection.reconnectSeconds} 秒`
    outsideWarning.hidden = true
  }
  else if (frame.phase === 'countdown') {
    const digit = startCountdown(frame)
    if (digit) {
      notice = String(digit)
      if (!preferences.auto && own?.alive && !lastDrivingInput?.throttle) hint = `按住 ${actionHint('throttle')} 加速`
    }
  }
  else if (showSuddenDeathNotice) notice = '进入突然死亡'
  else if (frame.phase === 'playing' && own && !own.alive && own.lives) {
    const remaining = own.respawnAt - frame.tick
    if (remaining <= 0) notice = '等待重生'
    else if (!showSuddenCountdown || remaining < secondsToSuddenDeath * TICK_HZ) {
      respawnSeconds = Math.ceil(remaining / TICK_HZ)
    }
  } else if (frame.phase === 'playing' && own?.alive && (!arena.bowlDepth || own.grounded) && own.speed < minimumSpeed + 2
      && (!protectedFor || (!preferences.auto && !lastDrivingInput?.throttle))) {
    lowSpeed = true
    notice = '低速淘汰线 ' + rules.minimumSpeed + ' km/h'
    if (!preferences.auto && !lastDrivingInput?.throttle) notice += ' · 按住 ' + actionHint('throttle') + ' 加速'
  }
  if (showSuddenCountdown) {
    // Keep urgent driving warnings visible under the countdown.
    hint = notice
    lowSpeed = false
    notice = suddenCountdown + ' 秒后进入突然死亡'
  }
  $('race-status').hidden = !notice
  hudText($('race-status'), notice)
  $('respawn-countdown').hidden = !respawnSeconds
  if (respawnSeconds) hudText($('respawn-seconds'), String(respawnSeconds))
  $('race-hint').hidden = !hint
  hudText($('race-hint'), hint)
  $('race-status').dataset.phase = showSuddenDeathNotice || showSuddenCountdown ? 'sudden-death' : frame.phase
  $('race-status').classList.toggle('speed-warning', lowSpeed)
  const family = mode === 'local' && connection.socket?.family
  hudText($('stats'), metrics.fps ? metrics.fps + ' FPS' + (family ? ' · ' + family : '') +
    (mode === 'local' && connection.latency !== undefined ? ' · ' + Math.round(connection.latency) + ' ms' : '') : '')
  radar(frame, riders, target)
}
function downloadReport() {
  const result = { recordedAt: new Date().toISOString(), build: import.meta.env.VITE_BUILD_HASH, browser: navigator.userAgent,
    screen: [screen.width, screen.height], devicePixelRatio, backend: view?.engine.name, dynamicRange: canvas.dataset.dynamicRange,
    gpu: view?.adapterInfo(), renderSize: [view?.engine.getRenderWidth(), view?.engine.getRenderHeight()],
    viewport: [innerWidth, innerHeight],
    arena: arena.id, mode, ipFamily: connection.socket?.family, rules, graphics: preferences.graphics, ...metrics.report(),
    browserCallbackFps: callbackSumMs ? Number((1000 * callbackCount / callbackSumMs).toFixed(2)) : null,
    snapshotHz: snapshotSumMs ? Number((1000 * snapshotCount / snapshotSumMs).toFixed(2)) : null,
    framesSkippedByCap,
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
  return mode !== 'menu' && !!frame && frame.phase !== 'finished' && !controls.spectating && !document.hidden && controls.enabled
    && (mode !== 'local' || !connection.reconnecting)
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
let heldFrame = false
let dueAt = 0
let lastCap: number | undefined
const standardFrameMs = 1000 / 60
let previousAnimation = 0
let previousCallbackMs = standardFrameMs
let fastestCadenceMs = standardFrameMs
let nextPadRefresh = 0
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
function menuScope() {
  if (dialog.open) return dialog.querySelector<HTMLDialogElement>('dialog[open]') ?? dialog
  return controls.editing ? $('layout-bar') : mode === 'menu' ? $('home') : null
}

function followRider(id: string | undefined) {
  if (cameraRider === id) return
  cameraRider = id
  centerLook()
  lastHud = -Infinity
}
function stepSpectator(step: number) {
  if (!step || !controls.spectating || !frame || !controls.enabled || document.hidden) return
  const alive = frame.riders.filter(r => r.alive)
  if (alive.length < 2) return
  const current = alive.findIndex(r => r.id === cameraRider)
  // A deliberate switch can skip the crash camera or a just-eliminated target.
  crash = undefined
  const next = current < 0 ? (step < 0 ? alive.length - 1 : 0) : (current + step + alive.length) % alive.length
  followRider(alive[next].id)
}

function animation(now: number) {
  requestAnimationFrame(animation)
  if (landscape.open) return
  if (!document.hidden) {
    if (currentPanel === 'settings' && openTab === 'touch' && gyro.ready) {
      const steer = gyro.steer(preferences.gyroDeadzone, preferences.gyroSensitivity)
      $('gyro-meter').style.setProperty('--steer', (50 + steer * 50).toFixed(1) + '%')
    }
    if (currentPanel === 'settings' && openTab === 'input' && now >= nextPadRefresh) {
      refreshPadOptions()
      nextPadRefresh = now + 250
    }
    const scope = menuScope()
    const pad = getPad(preferences.padDevice)
    menuPad.poll(pad, preferences, now, scope, binding || !document.hasFocus(),
      () => { if (dialog.open) closePanel(); else if (controls.editing) $('layout-done').click() }, togglePause)
    // Sample short button taps even when the render cap skips this frame.
    controls.onSpectatorStep?.(controls.spectatorStep(pad))
  }
  if (!view || !canPresent()) { previousRender = 0; return }
  if (canvas.dataset.arenaModel !== view.arenaModelSource) {
    canvas.dataset.arenaModel = view.arenaModelSource
    heldFrame = false
  }
  // Keep polling input for menu navigation. Only the 3D backdrop can rest.
  // In a live room even the pause menu must keep following the host.
  const idle = frame?.phase === 'finished' || (mode !== 'local' && dialog.open) || (mode === 'solo' && controls.editing)
    || (mode === 'menu' && view.reducedMotion.matches)
  if (idle && heldFrame) {
    previousAnimation = previousRender = 0
    dueAt = now
    return
  }
  heldFrame = false
  const cap = preferences.graphics.fps
  const measuringRace = frame?.phase === 'playing' && (mode === 'local' ? !connection.reconnecting : !soloPaused())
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
  const dt = idle ? 0 : Math.min(interval / 1000, .09)
  const resolutionBudgetMs = cap > 0 ? Math.max(1000 / cap, fastestCadenceMs) : fastestCadenceMs
  if ((measuringRace || (mode === 'menu' && !idle && preferences.preset === 'auto' && canvas.classList.contains('render-ready')))
      && view.measure(dt, resolutionBudgetMs / 1000)) refreshDisplay()
  if (mode === 'menu') {
    view.menu(dt, controls.editing)
    heldFrame = idle && canvas.classList.contains('render-ready') && view.scene.isReady()
    return
  }
  if (!frame) return
  if (measuringRace && measuredInterval !== undefined && interval > 0 && interval < 1000) metrics.frame(now, interval, view.renderScale)
  // Keep the last rendered direction while solo input is suspended, even when looking back.
  if (!idle) rearView = controls.sampleCamera(dt, rotateLook)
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
  const own = riders.find(r => r.id === player)
  const local = own?.alive ? own : undefined
  // Keep the impact in view. Short respawns shouldn't cut to another rider for a few frames.
  const impact = crash && !local && frame.tick - crash.tick < TICK_HZ *
    (own?.lives && own.respawnAt - crash.tick <= TICK_HZ * 1.25 ? 1.25 : .7)
  const target = impact ? undefined : local ?? riders.find(r => r.alive && r.id === cameraRider)
    ?? riders.find(r => r.alive && r.team === own?.team) ?? riders.find(r => r.alive && r.id === crash?.killer)
    ?? riders.find(r => r.alive)
  followRider(impact ? player : target?.id)
  const perspective = controls.first ? 'first' : 'third'
  if (canvas.dataset.view !== perspective) {
    centerLook()
    canvas.dataset.view = perspective
  }
  if (canvas.dataset.rear !== String(rearView)) canvas.dataset.rear = String(rearView)
  const renderStart = performance.now()
  presentTrails(remoteRenderTick)
  view.showSkillBalls(frame.skillBalls ?? [], now)
  const renderTiming = view.race(riders, cameraRider, !impact && controls.first, !impact && rearView, frame.ring, dt,
    frame.phase === 'playing' ? frame.tick + clamp((now - received) / inputPeriod, 0, 2) : Infinity, minimumSpeed,
    impact ? 0 : lookYaw, impact ? 0 : lookPitch,
    local?.id, controls.enabled ? lastDrivingInput?.steer ?? 0 : 0, rules.friendlyFire)
  flash.draw(canvas, frame.tick, preferences.graphics.reduceFlash, audio)
  if (measuringRace) metrics.render(performance.now() - renderStart, renderTiming)
  if (waitingInput?.predictedAt !== undefined && local && predicted && predicted.ack > waitingInput.sequence) {
    metrics.input(waitingInput.source, waitingInput.at, waitingInput.predictedAt, performance.now())
    waitingInput = undefined
  }
  const audible = frame.phase !== 'finished' && (mode === 'local' ? !connection.reconnecting : !dialog.open)
  audio?.ride(target, audible)
  if (audible && (target || own)) audio?.trails?.update(riders, target ?? own, view.trailEnds, dt, view.bikeTilt)
  else audio?.trails?.silence()
  if (idle) lastHud = -Infinity
  renderHud(now, target, riders)
  heldFrame = idle && view.scene.isReady()
}

let highlightedMenu = $('solo')
for (const button of $('home').querySelectorAll<HTMLButtonElement>('.menu')) {
  const highlight = () => {
    if (highlightedMenu === button) return
    highlightedMenu.removeAttribute('data-menu-highlight')
    button.dataset.menuHighlight = ''
    highlightedMenu = button
  }
  button.addEventListener('focus', highlight)
  const select = () => {
    highlight()
    button.focus({ preventScroll: true })
  }
  button.addEventListener('click', select)
  button.addEventListener('pointermove', event => {
    if (highlightedMenu === button || (event.pointerType !== 'mouse' && event.pointerType !== 'pen')) return
    delete button.dataset.padFocus
    select()
  })
}
$('solo').onclick = () => { void audio?.unlock().catch(console.warn); setupSolo() }
$('lan').onclick = () => openLanes()
$('settings').onclick = () => { settingsBack = false; showSettings() }
$('pause').onclick = pause
$('teams').addEventListener('pointerdown', event => {
  if (event.button !== 0 || !controls.enabled || boardHold !== undefined) return
  event.preventDefault()
  $('teams').setPointerCapture(event.pointerId)
  holdBoard(event.pointerId)
})
$('teams').addEventListener('lostpointercapture', event => releaseBoard(event.pointerId))
window.addEventListener('keyup', event => { if (event.code === 'Tab') releaseBoard('Tab') })
$('close-panel').onclick = closePanel
$('report').onclick = downloadReport
$('previous-rider').onclick = () => stepSpectator(-1)
$('next-rider').onclick = () => stepSpectator(1)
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
  if (landscape.open) return
  // Driving bindings get first use of Tab, including older custom layouts.
  if (event.code === 'Tab' && controls.enabled && !event.defaultPrevented && !event.altKey && !event.ctrlKey && !event.metaKey) {
    event.preventDefault()
    if (!event.repeat) holdBoard('Tab')
    return
  }
  const scope = menuScope()
  if (scope && !binding) {
    navigateMenuByKey(event, scope)
    if (event.defaultPrevented) return
  }
  if (event.code === 'Escape' && !event.defaultPrevented && (currentPanel === 'pause' || controls.enabled)) {
    event.preventDefault()
    if (!event.repeat) togglePause()
    return
  }
  if (!controls.spectating && !event.repeat && ['left', 'right', 'throttle', 'brake'].some(action => preferences.keys[action as Action].includes(event.code))) {
    noteDrivingInput('keyboard')
  }
})
function moveLook(dx: number, dy: number, touch = false) {
  const radiansPerCount = touch
    ? Math.PI * preferences.touchLookSensitivity / Math.max(1, Math.min(canvas.clientWidth, canvas.clientHeight))
    : CAMERA.mouseRadiansPerCount * preferences.mouseSensitivity
  rotateLook(dx * radiansPerCount, -dy * radiansPerCount)
}
function rotateLook(deltaYaw: number, deltaPitch: number) {
  const yaw = lookYaw + deltaYaw
  lookYaw = controls.first ? clamp(yaw, -1.65, 1.65) : Math.atan2(Math.sin(yaw), Math.cos(yaw))
  const pitch = lookPitch + deltaPitch
  lookPitch = controls.first ? clamp(pitch, -.57, .53)
    : clamp(pitch, CAMERA.chasePitch - CAMERA.chaseMaxElevation, CAMERA.chasePitch + CAMERA.chaseMaxLookUp)
  canvas.dataset.lookYaw = String(lookYaw)
}
window.addEventListener('contextmenu', event => {
  if (event.target === canvas && controls.spectating && controls.enabled) event.preventDefault()
})
window.addEventListener('pointerdown', async event => {
  if (event.target === canvas && event.pointerType === 'mouse' && (event.button === 0 || event.button === 2)) {
    controls.onSpectatorStep?.(event.button === 0 ? 1 : -1)
  }
  if (event.target !== canvas || event.button !== 0 || !controls.enabled || lookDrag || document.pointerLockElement) return
  const surface = canvas
  lookDrag = { id: event.pointerId, x: event.clientX, y: event.clientY }
  surface.setPointerCapture(event.pointerId)
  if (event.pointerType !== 'mouse') { event.preventDefault(); return }
  try { await surface.requestPointerLock?.({ unadjustedMovement: true }) }
  catch (error) {
    if (!(error instanceof DOMException) || error.name !== 'NotSupportedError' || !controls.enabled || canvas !== surface) return
    try { await surface.requestPointerLock() } catch { /* use drag when pointer lock is unavailable */ }
  }
})
window.addEventListener('pointermove', event => {
  if (!controls.enabled || document.pointerLockElement || !lookDrag || lookDrag.id !== event.pointerId) return
  moveLook(event.clientX - lookDrag.x, event.clientY - lookDrag.y, event.pointerType !== 'mouse')
  lookDrag.x = event.clientX
  lookDrag.y = event.clientY
})
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) window.addEventListener(type, event => {
  if ((event as PointerEvent).pointerId === lookDrag?.id) lookDrag = undefined
}, true)
document.addEventListener('mousemove', event => {
  if (controls.enabled && document.pointerLockElement === canvas) moveLook(event.movementX, event.movementY)
})
// The browser can consume Escape before keydown reaches the game. Only open
// the menu here: keydown or another exit event may have already opened it.
function pauseAfterBrowserExit() {
  if (controls.enabled && canPresent() && document.hasFocus()) pause()
}
document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement === canvas && controls.enabled) {
    mouseLookLocked = true
    lookDrag = undefined
    return
  }
  // Entering a menu, losing focus and leaving the race disarm this in releaseLookInput.
  const unlocked = mouseLookLocked && !document.pointerLockElement
  releaseLookInput()
  if (unlocked) pauseAfterBrowserExit()
})
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement) pauseAfterBrowserExit()
})
window.addEventListener('resize', () => {
  heldFrame = false
  view?.resize()
  refreshDisplay()
  if (dialog.open && $('arena-preview')) updateArenaPreview()
})
window.addEventListener('blur', () => { waitingInput = undefined; releaseLookInput(); releaseBoard() })
document.addEventListener('visibilitychange', () => {
  if (document.hidden) audio?.trails?.silence()
  previousRender = 0
  previousAnimation = 0
  previousCallbackMs = fastestCadenceMs = standardFrameMs
  // A hidden tab releases all held inputs. Give the driver a chance to take over
  // before the solo clock restarts, without pausing an authoritative room.
  if (!document.hidden && mode === 'solo' && !dialog.open && !controls.editing && frame?.phase !== 'finished') pause()
  else syncRacingActivity()
  if (document.hidden) {
    waitingInput = undefined
    releaseBoard()
    releaseLookInput()
  }
})
// Some mobile audio sessions require a fresh gesture after an interruption.
for (const type of ['pointerdown', 'touchend', 'keydown']) window.addEventListener(type, () => audio?.resumeIfNeeded())
function openMusicLink() {
  if (!location.hash.startsWith(MUSIC_HASH) || mode !== 'menu' || lobby || connection.joining
    || connection.reconnecting || controls.editing) return false
  const code = location.hash.slice(MUSIC_HASH.length)
  history.replaceState(history.state, '', location.pathname + location.search)
  settingsBack = false
  openTab = 'music'
  showSettings(code)
  return true
}
const initialInvite = roomInvite(new URLSearchParams(location.search))
const hasInvite = initialInvite.code || initialInvite.server !== undefined
// A manual update restores the form once, without publishing its contents in the URL
// or connecting to the server until the player confirms again.
const draft = history.state?.deadlineSetup
if (draft) history.replaceState({ ...history.state, deadlineSetup: undefined }, '')
const musicOpened = !draft && !hasInvite && openMusicLink()
if (draft?.solo) setupSolo(draft.solo)
else if (draft?.lan || hasInvite) openLanes(draft?.lan)
window.addEventListener('hashchange', openMusicLink)
bindLandscape(landscape, () => {
  controls.clear()
  controls.releaseGamepad()
  cancelBind()
  gyro.recenter(true)
  releaseBoard()
  releaseLookInput()
  waitingInput = undefined
  previousAnimation = previousRender = 0
  updateTouch()
  syncRacingActivity()
})
if (preferences.touchMode === 'gyro') gyro.restore()
if (!musicOpened && !draft) connection.restore(initialInvite)
const updates = watchUpdates(() => {
  if (mode !== 'menu' || lobby || connection.joining || connection.reconnecting || controls.editing) return 'busy'
  if (!dialog.open) return 'home'
  return currentPanel === 'solo' || currentPanel === 'lan' ? 'setup' : 'busy'
}, () => {
  if (currentPanel === 'solo') {
    const form = $<HTMLFormElement>('match-form')
    return { solo: form.checkValidity() ? readForm(form) : soloSetup() }
  }
  return { lan: { code: $<HTMLInputElement>('room-code').value, name: $<HTMLInputElement>('driver-name').value,
    server: $('server-field').hidden ? undefined : $<HTMLInputElement>('server-address').value } }
})
async function readyToPlay(form: HTMLFormElement) {
  if (form.hasAttribute('aria-busy')) return false
  form.setAttribute('aria-busy', 'true')
  const stale = await updates.beforeStart(currentPanel === 'solo')
  form.removeAttribute('aria-busy')
  if (!dialog.open || !form.isConnected) return false
  if (!stale) return true
  status('发现新版本，请先更新游戏')
  dialog.querySelector<HTMLButtonElement>('[data-update]')!.focus()
  return false
}
const artReady = loadArt().then(art => {
  audio = new Audio(art, preferences)
  syncAudio()
  if (navigator.userActivation?.hasBeenActive) audio.resumeIfNeeded()
  // Let the browser transfer the two GLBs while it parses the engine.
  for (const path of [art.bike, art.driver]) {
    if (!path) continue
    const link = document.createElement('link')
    link.rel = 'preload'
    link.as = 'fetch'
    link.crossOrigin = 'anonymous'
    link.href = path
    document.head.append(link)
  }
  return art
})
renderReady = Promise.all([artReady, import('./client/render.ts')]).then(async ([art, { View }]) => {
  const initialGraphics = viewSettings()
  const renderer = await View.create(canvas, art, initialGraphics, new URLSearchParams(location.search).get('gpuTiming') === '1')
  canvas = renderer.engine.getRenderingCanvas() ?? canvas
  renderer.bindDynamicRange(canvas, () => {
    heldFrame = false
    refreshDisplay()
  })
  // Settings are already interactive while the engine and meshes are downloading.
  renderer.apply(viewSettings())
  canvas.dataset.bikeModel = renderer.modelSource
  canvas.dataset.driverModel = renderer.driverSource
  renderer.engine.onContextLostObservable.add(() => setGraphicsLost(true))
  renderer.engine.onContextRestoredObservable.add(() => setGraphicsLost(false))
  view = renderer
  renderer.arenaScene(ARENAS[0])
  renderer.menu(0, controls.editing)
  await renderer.scene.whenReadyAsync()
  canvas.classList.add('render-ready')
  $('loading').hidden = true
  const webGpu = renderer.engine.isWebGPU
  const fallback = !webGpu && initialGraphics.backend === 'webgpu'
  canvas.dataset.runtime = (webGpu ? 'WEBGPU' : 'WEBGL 2') + ' · 准备就绪' + (fallback ? '（WebGPU 不可用）' : '')
  canvas.dataset.gpu = JSON.stringify(renderer.adapterInfo())
  refreshDisplay()
  return renderer
}).catch(error => {
  $('loading').hidden = true
  status('无法加载竞技场，请检查网络和浏览器的硬件加速设置。' + (error as Error).message)
  throw error
})
void renderReady.then(prepareOffline, () => {})
requestAnimationFrame(animation)

