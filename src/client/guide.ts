import { PHYSICS, SUDDEN_DEATH_OUTSIDE_TIME } from '../config/defaults.ts'
import type { Rules } from '../config/defaults.ts'
import { arenaById } from '../shared/maps.ts'
import { getPad, keyLabel, padLabel, touchDevice } from './input.ts'
import type { Preferences, Action } from './input.ts'
import { escape } from './templates.ts'

const diagrams = {
  speed: `<path d="M12 40a30 30 0 0 1 60 0" opacity=".24" stroke-width="6"/>
    <path d="M12 40a30 30 0 0 1 43-27" stroke-width="6"/><path d="m42 40 19-21" stroke="white" stroke-width="3"/><circle cx="42" cy="40" r="4" fill="white"/>`,
  wall: `<path d="M5 43h22q11 0 11-11V22q0-11 11-11h12" stroke-width="4"/>
    <path d="m59 5 17 6-17 6 3-6Z" fill="currentColor"/><g stroke="#ff658a"><path d="M79 33H61" stroke-width="4"/>
    <path d="m63 27-16 6 16 6-3-6Z" fill="#ff658a"/><path d="m33 28 10 10m0-10L33 38" stroke="white"/></g>`,
  jump: `<path d="M4 43h25V32L4 43m42 0h32" opacity=".7"/>
    <path d="M12 37Q56 -5 75 37" stroke-dasharray="4 4"/>
    <circle cx="48" cy="16" r="10" fill="#241938" stroke="#cda1ff"/><path d="m43 18 5-5 5 5" stroke="white"/>`,
  bowl: `<path d="M6 8q0 35 29 35h14Q78 43 78 8" stroke-width="3"/><path d="M54 34q21-27 13-14" stroke-dasharray="3 5"/>
    <path d="M49 12v19m-6-6 6 6 6-6" stroke="#ffd065"/>`,
  ring: `<circle cx="42" cy="26" r="22" stroke="#77aaff" stroke-dasharray="4 4"/><circle cx="42" cy="26" r="13" fill="#123662" stroke="#70bcff"/>
    <path d="M4 26h17m-6-6 6 6-6 6m65-6H63m6-6-6 6 6 6"/>`,
}
function move(icon: keyof typeof diagrams, title: string, body: string) {
  return `<div class="move"><svg viewBox="0 0 84 52" aria-hidden="true" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${diagrams[icon]}</svg>
    <div><h3>${title}</h3><p>${body}</p></div></div>`
}
export function guideRules(mapId: string, r: Rules, grouped: boolean, auto: boolean) {
  const map = arenaById(mapId)
  const allies = !grouped ? '' : r.friendlyFire ? '队友光墙也致命。' : '队友光墙半透明，可穿过。'
  const start = Math.max(PHYSICS.launchProtection, r.spawnProtection)
  return move('speed', auto ? '自动加速已开启' : '按住油门起步',
    `起步保护 ${start} 秒，之后低于 <b>${r.minimumSpeed} km/h</b> 会自毁。入弯前轻刹能缩小转弯半径。`) +
    move('wall', '抢到前面，横切封路',
      `光墙持续 ${r.trailTime} 秒，撞上自己的也会丢命。${allies}保护期间可穿墙，不留墙。`) +
    (map.pickupSpawns?.some(point => point.pool === 'skills')
      ? move('jump', '冲上跳台，拾取空中技能球', '<em>紫球</em>能跳过光墙，<strong>金球</strong>能瞬间提速。一次限带一个，落地后使用。')
      : move('bowl', '沿侧壁绕行', '借侧壁冲上高处。腾空时转动车头不改变飞行方向，落地前记得对准出口。')) +
    (r.shrinking ? move('ring', '留在蓝圈内',
      `出圈 ${r.outsideTime} 秒扣命。首轮缩圈后进入突然死亡，不再复活，出圈 ${SUDDEN_DEATH_OUTSIDE_TIME} 秒即淘汰。`) : '')
}

export function guideBindings(root: HTMLElement, p: Preferences) {
  const devices = { keys: '键盘', pad: '手柄', touch: '触屏' }
  const steer = { joystick: '虚拟摇杆', drag: '左右拖动', gyro: '倾斜设备' }[p.touchMode]
  const touch = { throttle: '油门', brake: '刹车', view: '视角', rear: '回头', skill: '技能', left: steer, right: steer }
  root.innerHTML = `<nav aria-label="查看操作方式">${Object.entries(devices).map(([id, name]) =>
    `<button type="button" data-device="${id}">${name}</button>`).join('')}</nav><dl></dl><p></p>`
  const buttons = root.querySelectorAll('button')
  function select(device: keyof typeof devices) {
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.device === device))
    const codes = (action: Action) => device === 'keys' ? p.keys[action].map(keyLabel).join(' / ')
      : device === 'pad' ? padLabel(p.pad[action]) : touch[action]
    const row = (label: string, value: string) => `<div><dt>${label}</dt><dd>${escape(value)}</dd></div>`
    root.querySelector('dl')!.innerHTML =
      row('转向', device === 'touch' ? steer : codes('left') + '　' + codes('right')) +
      row('加速', codes('throttle')) + row('刹车', codes('brake')) + row('使用技能', codes('skill')) +
      row('切换视角', codes('view')) + row('按住回头', codes('rear')) +
      row('查看战况', device === 'touch' ? '按住顶部车手栏'
        : device === 'keys' && !Object.values(p.keys).some(keys => keys.includes('Tab')) ? '按住 Tab' : '比赛菜单 → 战况') +
      row('比赛菜单', device === 'pad' ? padLabel(p.padMenu.pause) : device === 'keys' ? 'Esc' : '右上角暂停')
    root.querySelector('p')!.textContent = device === 'touch' ? '在空白处拖动可环视，转向和油门可以同时操作。'
      : device === 'keys' ? '点击赛场后，用鼠标环视。按 Esc 释放鼠标。' : '手柄选择、死区和改键都在「设置 → 键盘与手柄」。'
  }
  for (const button of buttons) button.onclick = () => select(button.dataset.device as keyof typeof devices)
  select(getPad(p.padDevice) ? 'pad' : touchDevice() ? 'touch' : 'keys')
}
