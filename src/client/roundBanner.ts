import { COLORS } from '../config/defaults.ts'
import type { Frame, Rider } from '../shared/protocol.ts'
import { musicTitle } from './musicSettings.ts'
import { escape } from './templates.ts'
import helmet from './mvp-helmet.svg?raw'

const riderColor = (rider: Rider) => COLORS[rider.color ?? rider.team] ?? COLORS[0]
const arrows = '<svg viewBox="0 0 30 22" aria-hidden="true"><path d="M2 2l12 9-12 9m12-18 12 9-12 9"/></svg>'

export function roundBanner(frame: Frame, self: Rider | undefined, winnerName: string) {
  const draw = frame.winner === null
  const won = self && self.team === frame.winner
  const title = draw ? '回合平局' : won ? '回合胜利'
    : `<bdi>${escape(winnerName)}</bdi>赢得回合胜利`
  const color = draw ? '#c8deee' : won ? riderColor(self) : '#ff514b'
  const ribbon = `<div class="round-ribbon${!draw && !won ? ' lost' : ''}" style="--tone:${color}">
    ${arrows}<strong>${title}</strong>${arrows}
  </div>`
  if (draw) return ribbon

  // An older host may only send the winning team.
  const team = frame.riders.filter(r => r.team === frame.winner)
  const mvp = team.find(r => r.id === frame.mvp) ?? team.find(r => r.alive) ?? team[0]
  if (!mvp) return ribbon
  const song = frame.victory && (frame.victory.name || musicTitle(frame.victory.url))
  return ribbon + `<div class="round-mvp" style="--tone:${riderColor(mvp)}">
    <div class="mvp-profile">
      ${helmet}
      <div class="mvp-copy">
        <span>回合MVP</span>
        <bdi>${escape(mvp.name)}</bdi>
        ${song ? `<small><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6 4l12-2v12a3 2.5 0 1 1-2-2.36V6L8 7.4V16a3 2.5 0 1 1-2-2.36Z"/></svg><bdi>${escape(song)}</bdi></small>` : ''}
      </div>
    </div>
  </div>`
}
