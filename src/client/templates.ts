import { COLORS, DEFAULT_RULES, RULE_LIMITS } from '../config/defaults.ts'
import type { Rules } from '../config/defaults.ts'
import { ARENAS } from '../shared/maps.ts'
import type { Frame, Lobby, Rider } from '../shared/protocol.ts'
import { ACTIONS, MENU_ACTIONS, TOUCH_LABELS, VOLUMES, keyLabel, padLabel } from './input.ts'
import type { Action, MenuAction, Preferences, TouchAction } from './input.ts'

export const escape = (value: unknown) => String(value).replace(/[&<>"']/g, ch =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch)
export const selected = (a: unknown, b: unknown) => a === b ? 'selected' : ''
const checked = (value: unknown) => value ? 'checked' : ''

function scoreDriver(rider: Rider, player: string) {
  return `<span class="score-driver" style="--team:${COLORS[rider.color ?? rider.team]}">${escape(rider.name)}${rider.id === player ? '<small>我</small>' : ''}</span>`
}

export function liveTable(frame: Frame, player: string, lobby?: Lobby) {
  const grouped = !!lobby?.grouped
  const riders = [...frame.riders].sort((a, b) => frame.scores[b.team] - frame.scores[a.team] || a.team - b.team)
  const rows = riders.map(r => {
    const offline = lobby?.players.some(p => p.id === r.id && p.offline)
    const state = offline ? '重连中' : r.alive ? '在场' : r.lives ? '复活中' : '已淘汰'
    return `<tr class="${r.id === player ? 'own-score' : ''}">
      ${grouped ? `<td>${Number(r.team) + 1} 队</td>` : ''}
      <th scope="row">${scoreDriver(r, player)}</th>
      <td class="${offline ? 'pending' : r.alive ? 'racing' : ''}">${state}</td>
      <td>${Number(r.lives)}</td><td>${Number(r.kills)}</td><td>${Number(frame.scores[r.team])}</td></tr>`
  }).join('')
  return `<table class="live-table"><thead><tr>${grouped ? '<th>队伍</th>' : ''}<th class="names">车手</th>
    <th>状态</th><th>生命</th><th>击杀</th><th>胜局</th></tr></thead><tbody>${rows}</tbody></table>`
}

export function scoreTable(frame: Frame, player: string, grouped: boolean) {
  const scores = Object.entries(frame.scores).sort((a, b) => b[1] - a[1])
  let rank = 0
  const rows = scores.map(([team, points], index) => {
    if (points !== scores[index - 1]?.[1]) rank = index + 1
    const members = frame.riders.filter(rider => rider.team === Number(team))
    const local = members.some(rider => rider.id === player)
    const names = members.map(rider => scoreDriver(rider, player)).join('')
    const kills = members.reduce((sum, rider) => sum + Number(rider.kills), 0)
    return `<tr class="${local ? 'own-score' : ''}"><td class="score-rank${rank === 1 ? ' leader' : ''}">${rank}</td>
      <th scope="row">${grouped ? `<strong>队伍 ${Number(team) + 1}</strong>` : ''}<div class="score-members">${names}</div></th>
      <td>${kills}</td><td>${Number(points)}</td></tr>`
  }).join('')
  return `<table class="scores"><thead><tr><th>名次</th><th>${grouped ? '队伍' : '车手'}</th><th>击杀</th><th>胜局</th></tr></thead>
    <tbody>${rows}</tbody></table>`
}
const titles: Record<keyof Rules, string> = {
  lives: '每人生命数', rounds: '局数', trailTime: '尾流保留（秒）', minimumSpeed: '低速淘汰线（km/h）',
  friendlyFire: '队友尾流伤害', shrinking: '两阶段缩圈', shrinkStart: '开局等待（秒）',
  shrinkDuration: '第一阶段收缩（秒）', shrinkHold: '阶段间停留（秒）', shrinkSpeed: '第二阶段收缩（米/秒）',
  outsideTime: '出圈倒计时（秒）', respawnTime: '复活等待（秒）', spawnProtection: '起步及复活保护（秒）',
}
const difficulties = ['入门', '标准', '专家']
const nameEditor = `<dialog id="name-editor" aria-labelledby="name-editor-title">
  <form id="rename-form">
    <label class="field"><span id="name-editor-title">修改车手昵称</span>
      <input id="room-name" type="text" maxlength="20" required autocomplete="off" spellcheck="false" enterkeyhint="done" autofocus>
    </label>
    <div class="actions"><button type="button" class="quiet" id="cancel-rename">取消</button>
      <button type="submit" class="primary">保存</button></div>
  </form>
</dialog>`

export function roomRoster(room: Lobby, player: string) {
  const online = room.players.filter(p => !p.offline).length
  const seats = room.players.map(p => {
    const you = p.id === player
    const name = escape(p.name)
    const label = you && room.canRename
      ? `<button type="button" id="edit-name" title="修改昵称" aria-label="修改昵称，当前昵称 ${name}">
          <b>${name}</b><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true">
            <path d="M4 15.5 16.5 3a2 2 0 0 1 2.8 0L21 4.7a2 2 0 0 1 0 2.8L8.5 20 3 21zM14 5.5l4.5 4.5"/>
          </svg></button>`
      : `<b title="${name}">${name}</b>`
    const role = p.offline ? '重连中' : p.id === room.host ? '房主' : you ? '我' : ''
    const team = !room.grouped ? '' : room.host === player || you
      ? `<select data-player="${escape(p.id)}" aria-label="${name}的队伍">${COLORS.map((_, i) =>
        `<option value="${i}" ${selected(i, p.team)}>队伍 ${i + 1}</option>`).join('')}</select>`
      : `<small class="seat-team">队伍 ${Number(p.team) + 1}</small>`
    return `<div style="--team:${COLORS[p.color ?? p.team]}" class="${you ? 'own-seat' : ''} ${p.offline ? 'offline' : ''}">
      <i></i>${label}${role ? `<small>${role}</small>` : ''}${team}</div>`
  }).join('')
  return `<div class="room-count"><strong>在线车手 ${online} / 8</strong><span>${room.grouped ? '多人组队' : '自由混战'}</span></div>
    <div class="players">${seats}</div>`
}

export function guestBrief({ players, bots, difficulty, rules }: Lobby) {
  const count = Math.min(8 - players.length, bots)
  const ai = count ? `${count} 名${difficulties[difficulty - 1]} AI` : '无 AI'
  return `<div class="guest-brief">
    <h3>等待房主开始比赛</h3><p>${rules.lives} 条命 · ${rules.rounds} 局 · 尾流 ${rules.trailTime} 秒</p>
    <p>${ai} · ${rules.shrinking ? '两阶段缩圈' : '不缩圈'}</p></div>
    <details class="match-rules"><summary>对战规则</summary><dl class="rule-values">
    ${(Object.keys(titles) as (keyof Rules)[]).map(key => {
      const v = rules[key]
      return `<div><dt>${titles[key]}</dt><dd>${typeof v === 'boolean' ? v ? '开启' : '关闭' : escape(v)}</dd></div>`
    }).join('')}</dl></details>`
}
const quickRules = ['lives', 'rounds', 'trailTime'] as const

function stepField(name: string, title: string, value: number, [min, max, step]: readonly [number, number, number]) {
  return `<div class="field step-field">
    <label for="field-${name}">${title}</label>
    <div class="stepper">
      <button type="button" tabindex="-1" data-step="-1" aria-label="减少${title}">-</button>
      <input type="number" id="field-${name}" name="${name}" value="${value}" min="${min}" max="${max}"
        step="${step === 1 ? 1 : 'any'}" data-pad-step="${step}" required>
      <button type="button" tabindex="-1" data-step="1" aria-label="增加${title}">+</button>
    </div>
  </div>`
}
function ruleFields(rules: Rules) {
  const field = (key: keyof Rules) => {
    if (key === 'friendlyFire' || key === 'shrinking') return `<label class="toggle"><span>${titles[key]}</span><input type="checkbox" name="rule-${key}" ${checked(rules[key])}></label>`
    const [min, max, step] = RULE_LIMITS[key]
    return `<label class="field"><span>${titles[key]}</span><input type="number" name="rule-${key}" value="${rules[key]}" min="${min}" max="${max}" step="${step === 1 ? 1 : 'any'}" data-pad-step="${step}" required></label>`
  }
  const other = (Object.keys(DEFAULT_RULES) as (keyof Rules)[]).filter(key =>
    key !== 'friendlyFire' && key !== 'shrinking' && !quickRules.some(quick => key === quick))
  return `<details class="match-rules"><summary>更多规则<span id="rules-summary"></span></summary>
    <div class="rule-fields">
      <div>${field('friendlyFire')}${other.filter(key => !key.startsWith('shrink')).map(field).join('')}</div>
      <div>${field('shrinking')}${other.filter(key => key.startsWith('shrink')).map(field).join('')}</div>
    </div></details>`
}
export function colorPicker(color: number, occupied: number[] = []) {
  const names = ['冰蓝', '绯红', '金黄', '紫罗兰', '翡翠绿', '橙焰', '浅蓝', '玫粉']
  return `<div class="color-picker" role="radiogroup" aria-label="车手颜色">
    <span>车手颜色 <b id="color-name">${names[color]}</b></span>
    ${COLORS.map((hex, i) => `<input type="radio" name="color" style="--swatch:${hex}" value="${i}"
      aria-label="${names[i]}" title="${names[i]}${occupied.includes(i) ? ' · 已占用' : ''}"
      ${checked(i === color)} ${occupied.includes(i) ? 'disabled' : ''}>`).join('')}</div>`
}
function arenaPreview(arena: string, editable = false) {
  const map = ARENAS.find(item => item.id === arena) ?? ARENAS[0]
  const choice = editable
    ? `<div class="arena-picker"><button type="button" data-cycle="-1" aria-label="上一张赛场">‹</button>
      <select name="arena" aria-label="赛场">${ARENAS.map(a => `<option value="${a.id}" ${selected(a.id, arena)}>${escape(a.name)}</option>`).join('')}</select>
      <button type="button" data-cycle="1" aria-label="下一张赛场">›</button></div>`
    : `<h3 id="arena-name">${escape(map.name)}</h3>`
  return `<section class="arena-preview" aria-label="赛场预览">
    <div class="arena-title">${choice}</div>
    <p id="arena-description"></p>
    <div class="arena-map"><canvas id="arena-preview" width="672" height="672" aria-label="${escape(map.name)}俯视图"></canvas></div>
    <div class="arena-meta"><span id="arena-size"></span>
      <div class="arena-legend" aria-hidden="true"><span>障碍</span><span class="arena-ramp">坡道</span></div>
    </div>
  </section>`
}
type RoomOptions = { code: string; invite: string; server?: string; host: boolean; grouped: boolean }

function roomHeader({ code, invite, server }: RoomOptions) {
  return `
    <div class="invite">
      <canvas id="qr" aria-label="扫描加入房间"></canvas>
      <div class="room-id">
        <p>房间号<span> · 扫码加入</span></p><strong>${escape(code)}</strong>
        ${server ? `<div class="server-name" title="${escape(server)}">${escape(server)}</div>` : ''}
        <output id="invite-link" aria-label="邀请地址" hidden>${escape(invite)}</output>
      </div>
      <div class="invite-actions">
        <button type="button" id="copy" class="secondary">复制链接</button>
        <button type="button" id="copy-code" class="quiet">复制房间号</button>
      </div>
    </div>
    <div id="room-roster" data-code="${escape(code)}"></div>`
}

export function raceSetup({ arena, rules, bots, difficulty }: Pick<Lobby, 'arena' | 'rules' | 'bots' | 'difficulty'>,
  options: RoomOptions | { color: number }) {
  const solo = 'color' in options
  const map = (solo ? '' : roomHeader(options)) + arenaPreview(arena, solo || options.host)
  const drivers = solo ? colorPicker(options.color) : '<div id="room-color"></div>'
  if (!solo && !options.host) {
    return `<div class="match-layout room-layout">
      ${map}
      <div class="match-scroll">${drivers}<div id="guest-settings"></div></div>
    </div>${nameEditor}`
  }
  return `<form id="match-form" class="match-layout${solo ? '' : ' room-layout'}">
    ${map}
    <div class="match-controls">
      <div class="match-scroll">
        ${drivers}
        <div class="match-fields">
          <div class="opponents">
            ${stepField('bots', 'AI 数量', bots, [solo ? 1 : 0, 7, 1])}
            <label class="field"><span>AI 难度</span>
              <span class="difficulty" style="--level:${difficulty - 1}">
                <input type="range" name="difficulty" min="1" max="${difficulties.length}" step="1" value="${difficulty}">
                ${difficulties.map(s => `<span aria-hidden="true">${s}</span>`).join('')}
              </span>
            </label>
            ${solo ? '' : `<label class="toggle"><span>多人组队</span><input type="checkbox" name="grouped" ${checked(options.grouped)}></label>`}
          </div>
          <div class="basic-rules">${quickRules.map(key => stepField('rule-' + key, titles[key], rules[key], RULE_LIMITS[key])).join('')}</div>
        </div>
        ${ruleFields(rules)}
      </div>
      <div class="actions">${solo ? '<button type="button" id="reset-solo" class="quiet">恢复默认</button>' : '<button type="button" id="apply-room" class="secondary">同步设置</button>'}<button class="primary" type="submit">开始比赛 <span aria-hidden="true">→</span></button></div>
    </div>
  </form>${solo ? '' : nameEditor}`
}
export function sliderText(name: string, value: number) {
  if (Object.hasOwn(VOLUMES, name) || ['scale', 'opacity', 'deadzone'].includes(name)) return Math.round(value * 100) + '%'
  if (name.endsWith('Sensitivity')) return value + '×'
  if (name.startsWith('size-')) return value + ' px'
  return value + '°'
}
export function settings(p: Preferences, tab: 'graphics' | 'music' | 'input' | 'touch') {
  const tabs = `<nav class="settings-nav" aria-label="设置分类">${Object.entries({ graphics: '画质与音量', music: '音乐', input: '键盘与手柄', touch: '触屏与陀螺仪' }).map(([id, name]) =>
    `<button data-tab="${id}" ${id === tab ? 'aria-current="true"' : ''} type="button">${name}</button>`).join('')}</nav>`
  const card = (title: string, contents: string) => `<section class="settings-card"><h3>${title}</h3>${contents}</section>`
  const toggle = (name: string, text: string, value: boolean) => `<label class="toggle"><span>${text}</span><input name="${name}" type="checkbox" ${checked(value)}></label>`
  const slider = (name: string, text: string, value: number, lo: number, hi: number, step: number) =>
    `<label class="field settings-slider"><span>${text}</span><input name="${name}" type="range" value="${value}" min="${lo}" max="${hi}" step="${step}" style="--range-fill:${(value - lo) / (hi - lo) * 100}%"><output>${sliderText(name, value)}</output></label>`
  const choices = (name: string, text: string, value: unknown, values: Record<string, string>) =>
    `<label class="field"><span>${text}</span><select name="${name}">${Object.entries(values).map(([id, label]) =>
      `<option value="${id}" ${selected(String(value), id)}>${label}</option>`).join('')}</select></label>`
  let fields
  if (tab === 'music') fields = ''
  else if (tab === 'graphics') {
    const g = p.graphics
    const fps = [0, 30, 60, 90, 120, 144].includes(g.fps) ? g.fps : 'custom'
    fields = `<section class="display-state" aria-label="当前显示">
      <span id="display-size"></span><span id="offline-state" role="status"></span>
      <button id="fullscreen" class="secondary" type="button" hidden></button>
    </section>` + card('显示', `<div class="fields">
      ${choices('preset', '画质档位', p.preset, { auto: '自动', low: '低', medium: '中', high: '高', custom: '自定义' })}
      ${choices('backend', '渲染后端（刷新页面后生效）', g.backend, { webgpu: '优先 WebGPU', webgl: 'WebGL 2（兼容模式）' })}
      <div class="hdr-control">
        ${choices('hdr', 'HDR 输出（刷新页面后生效）', g.hdr, { auto: '自动', off: '关闭（SDR）' })}
        <button class="secondary" type="button" id="test-hdr" aria-haspopup="dialog" disabled>检测 HDR</button>
      </div>
      ${choices('fps-preset', '帧率上限', fps, { 0: '不限帧（跟随浏览器）', 30: '30 FPS', 60: '60 FPS', 90: '90 FPS', 120: '120 FPS', 144: '144 FPS', custom: '自定义' })}
      <label class="field" id="fps-custom" ${fps !== 'custom' ? 'hidden' : ''}><span>自定义帧率</span><input type="number" min="1" max="1000" name="fps" value="${g.fps || 60}"></label>
      ${slider('scale', g.dynamic ? '渲染比例上限' : '渲染比例', g.scale, .5, 1.75, .01)}
    </div>`) + card('画面效果', `<div class="fields">
      ${toggle('dynamic', '动态分辨率', g.dynamic)}${toggle('bloom', '光墙泛光', g.bloom)}
      ${toggle('shadows', '动态阴影', g.shadows)}${toggle('particles', '完整爆炸粒子', g.particles)}
      ${toggle('shake', '镜头震动', g.shake)}
      ${toggle('reduceFlash', '减弱闪光（定格画面）', g.reduceFlash)}
    </div>`) + card('音量', `<div class="fields">${(Object.keys(VOLUMES) as (keyof typeof VOLUMES)[])
      .map(key => slider(key, VOLUMES[key], p[key], 0, 1, .01)).join('')}</div>`)
  } else if (tab === 'input') {
    fields = card('驾驶输入', `<div class="fields">${toggle('auto', '自动加速（刹车优先）', p.auto)}
    ${slider('mouseSensitivity', '鼠标视角灵敏度', p.mouseSensitivity, .1, 3, .05)}
    ${slider('padLookSensitivity', '右摇杆视角灵敏度', p.padLookSensitivity, 0, 3, .05)}
    ${slider('deadzone', '手柄死区', p.deadzone, 0, .6, .01)}
    <label class="field"><span>当前手柄</span><select name="padDevice" id="pad-device"></select></label><small id="pad-details" aria-live="polite"></small></div>`) + card('按键绑定', `
    <table><thead><tr><th>动作</th><th>键盘</th><th>手柄</th></tr></thead><tbody>${Object.entries(ACTIONS).map(([id, name]) => {
      const action = id as Action
      return `<tr><th scope="row">${name}</th><td><button type="button" data-bind="keys:${id}">${escape(p.keys[action].map(keyLabel).join(' / '))}</button></td><td><button type="button" data-bind="pad:${id}">${escape(padLabel(p.pad[action]))}</button></td></tr>`
    }).join('')}${Object.entries(MENU_ACTIONS).map(([id, label]) => `<tr><th scope="row">${label}</th><td>${id === 'pause' ? 'Esc' : ''}</td>
      <td><button type="button" data-bind="padMenu:${id}">${escape(padLabel(p.padMenu[id as MenuAction]))}</button></td></tr>`).join('')}</tbody></table><button class="secondary" type="button" id="reset-bindings">还原默认键位</button>`)
  } else {
    fields = card('触屏转向', `<div class="fields">
      ${choices('touchMode', '转向方式', p.touchMode, { joystick: '虚拟摇杆', drag: '拖动转向', gyro: '陀螺仪' })}
      ${toggle('auto', '自动加速（刹车优先）', p.auto)}
      ${slider('dragSensitivity', '拖动灵敏度', p.dragSensitivity, .3, 2.5, .1)}
      ${slider('touchLookSensitivity', '滑动环视灵敏度', p.touchLookSensitivity, .1, 3, .05)}
      <small>空白处滑动环视。使用拖动转向时，屏幕右侧滑动环视。</small>
    </div>`) + card('陀螺仪', `<div class="fields">
      ${slider('gyroSensitivity', '陀螺仪灵敏度', p.gyroSensitivity, .3, 3, .1)}
      ${slider('gyroDeadzone', '陀螺仪死区（度）', p.gyroDeadzone, 0, 15, 1)}
    </div><div id="gyro-meter" aria-hidden="true" hidden></div>
    <button class="secondary" type="button" id="gyro">启用并校准陀螺仪</button>
    <small id="gyro-note" role="status"></small>`) + card('触控布局', `<div class="fields">${slider('opacity', '按钮透明度', p.opacity, .15, 1, .01)}</div>
    <button class="secondary" type="button" id="layout">编辑触控布局</button>
    <details><summary>按钮尺寸</summary><div class="fields">${Object.entries(TOUCH_LABELS).map(([id, text]) =>
      slider('size-' + id, text, p.positions[id as TouchAction].size, 36, 160, 2)).join('')}</div></details>`)
  }
  return `<div class="settings-layout">${tabs}<form id="preferences" data-section="${tab}" autocomplete="off">${fields}</form></div>`
}

