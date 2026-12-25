import { Match } from '../shared/simulation.ts'
import { SNAPSHOT_HZ, TICK_HZ } from '../config/defaults.ts'
import type { Input, StartData } from '../shared/protocol.ts'
let match: Match | undefined
let marker = 0
let eventMarker = 0
let lastTick = 0
let timer: ReturnType<typeof setInterval> | undefined
let last = 0
let lag = 0
const step = 1000 / TICK_HZ

function setRunning(running: boolean) {
  if (!running) {
    clearInterval(timer)
    timer = undefined
  } else if (timer === undefined) {
    last = performance.now()
    lag = 0
    timer = setInterval(tick, Math.max(1, Math.floor(step / 2)))
  }
}
self.addEventListener('message', event => {
  const data = event.data as { kind: string; start: StartData; round: number; input: Input; id: string; paused: boolean; victory?: unknown }
  if (data.kind === 'start') {
    match = new Match(data.start)
    match.setVictory('me', data.victory)
    marker = eventMarker = lastTick = 0
    self.postMessage(match.snapshot())
    setRunning(true)
  }
  if (data.kind === 'input') match?.input(data.id, data.input)
  if (data.kind === 'restart' && match?.restartRound(data.round)) {
    const frame = match.snapshot()
    marker = frame.trailCursor ?? 0
    eventMarker = 0
    self.postMessage({ kind: 'restarted', frame })
  }
  if (data.kind === 'victory') match?.setVictory('me', data.victory)
  if (data.kind === 'pause') setRunning(!data.paused && !!match && match.phase !== 'finished')
})
function tick() {
  if (!match || match.phase === 'finished') { setRunning(false); return }
  const now = performance.now()
  lag = Math.min(lag + now - last, step * 6)
  last = now
  if (lag < step) return
  while (lag >= step) {
    lag -= step
    match.step()
    if ((match.phase as string) === 'finished') break
  }
  if (match.tick % (TICK_HZ / SNAPSHOT_HZ) && (match.phase as string) !== 'finished') return
  const frame = match.snapshot(marker, eventMarker, lastTick)
  lastTick = frame.tick
  self.postMessage(frame)
  marker = frame.trailCursor ?? frame.trails.at(-1)?.id ?? Math.max(marker, frame.removedThrough)
  eventMarker = frame.events.at(-1)?.id ?? eventMarker
  if (frame.phase === 'finished') setRunning(false)
}

