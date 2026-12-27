import { MAX_BACKGROUND, MAX_VICTORY, MIN_WIN_SECONDS, MUSIC_NAME_LENGTH, WIN_SECONDS, musicUrl, shareableMusic, type Song } from '../shared/soundtrack.ts'
import type { Preferences } from './input.ts'
import { inspectAudio } from './audioRange.ts'
import { clipEnvelope, clipMedia, linkPlayer } from './linkAudio.ts'
import { hasMusic, type MusicItem } from './musicCode.ts'
import { musicShare } from './musicShare.ts'
import { snapSelection } from './musicTimeline.ts'
import { escape } from './templates.ts'

const templates = [
  { name: '网易云音乐', hint: '歌曲页链接中 id= 后的数字', url: 'https://music.163.com/song/media/outer/url?id={id}.mp3' },
]

function time(value: number) {
  const n = Math.round(value * 10)
  return Math.floor(n / 600) + ':' + String(Math.floor(n / 10) % 60).padStart(2, '0') + '.' + n % 10
}
function clipRange(start: number, seconds = WIN_SECONDS) {
  return time(start) + ' ~ ' + time(start + seconds)
}
export function musicTitle(url: string) {
  for (const template of templates) {
    const [prefix, suffix] = template.url.split('{id}')
    if (url.startsWith(prefix) && url.endsWith(suffix)) {
      const id = url.slice(prefix.length, -suffix.length)
      if (/^[\w-]+$/.test(id)) return template.name + ' · ' + id
    }
  }
  const source = new URL(url)
  const file = source.pathname.split('/').pop() || source.hostname
  try { return decodeURIComponent(file) } catch { return file }
}

export function musicSettings(form: HTMLFormElement, prefs: Preferences, save: (victory: boolean) => void, incoming?: string) {
  form.innerHTML = `<section class="settings-card music-editor">
    <div class="music-editor-heading"><label for="music-url">音乐链接</label>
      <button type="button" class="secondary" data-share-music>分享与导入</button></div>
    <div class="music-url"><input id="music-url" type="url" required maxlength="4096" spellcheck="false"
      placeholder="粘贴音频直链，如 https://example.com/music.mp3"><button class="primary" type="submit">载入</button></div>
    <div id="music-sharing" role="status"></div>
    <details class="music-examples" open>
      <summary>音乐直链示例</summary>
      ${templates.map(({ name, hint, url }, index) => `
        <div class="music-example">
          <div><strong>${name}</strong><small>${hint}</small>
            <code>${escape(url).replace('{id}', '<mark>{id}</mark>')}</code></div>
          <div><button type="button" class="secondary" data-fill="${index}" aria-label="填入${name}链接模板">填入</button>
            <button type="button" class="quiet" data-copy="${index}" aria-label="复制${name}链接模板">复制</button></div>
        </div>`).join('')}
    </details>
    <div id="music-tools" hidden>
      <div class="music-track"><label for="music-name">音乐名</label>
        <input id="music-name" maxlength="${MUSIC_NAME_LENGTH}" autocomplete="off">
        <output id="music-clock"></output></div>
      <div class="music-line" id="music-clip"><strong>获胜片段 · 最长 ${WIN_SECONDS} 秒</strong><output id="music-selection"></output></div>
      <div class="music-strip">
        <div class="music-ruler"><input type="range" min="0" step="0.1" aria-label="播放位置"></div>
        <div class="music-lane">
          <div class="music-window"></div>
          <input type="range" min="0" step="0.1" aria-label="拖动选择获胜片段">
        </div>
        <i aria-hidden="true"></i>
      </div>
      <div class="music-ticks"><span>0:00</span><span></span><span></span></div>
      <div class="music-controls">
        <div class="music-transport">
          <button type="button" class="secondary" data-back aria-label="播放头后退 0.1 秒">←</button>
          <button type="button" class="secondary" data-play aria-pressed="false">播放</button>
          <button type="button" class="secondary" data-forward aria-label="播放头前进 0.1 秒">→</button>
        </div>
        <div class="music-actions"><button type="button" class="secondary" data-bg>设为背景音乐</button></div>
      </div>
      <div class="music-controls music-clip-controls">
        <div class="music-duration">
          <label for="music-duration">时长<span>（秒）</span></label>
          <div class="music-spinner">
            <input id="music-duration" type="number" min="${MIN_WIN_SECONDS}" max="${WIN_SECONDS}" step="0.1" aria-label="获胜音乐时长秒数">
            <button type="button" data-extend aria-label="片段延长 0.1 秒"></button>
            <button type="button" data-shorten aria-label="片段缩短 0.1 秒"></button>
          </div>
          <label for="music-start">起点<span>（秒）</span></label>
        </div>
        <div class="music-start">
          <button type="button" class="secondary" data-left aria-label="选框左移 0.1 秒">-0.1s</button>
          <input id="music-start" type="number" min="0" step="0.1" aria-label="获胜音乐起点秒数">
          <button type="button" class="secondary" data-right aria-label="选框右移 0.1 秒">+0.1s</button>
        </div>
        <div class="music-actions">
          <button type="button" class="secondary" data-preview>试听片段</button>
          <button type="button" class="primary" data-win>设为获胜音乐</button>
        </div>
      </div>
      <small id="music-note" role="status"></small>
    </div>
  </section><div class="music-slots"></div>`
  const find = <T extends HTMLElement = HTMLElement>(s: string) => form.querySelector<T>(s)!
  const input = find<HTMLInputElement>('#music-url'), note = find('#music-note'), tools = find('#music-tools')
  const linkNote = find('#music-sharing')
  const feedback = () => tools.hidden ? linkNote : note
  const examples = find<HTMLDetailsElement>('.music-examples')
  const strip = find('.music-strip'), windowBar = find('.music-window'), cursor = find('.music-strip i')
  const slider = find<HTMLInputElement>('.music-lane input'), number = find<HTMLInputElement>('#music-start')
  const ruler = find<HTMLInputElement>('.music-ruler input'), clock = find('#music-clock')
  const play = find('[data-play]'), preview = find('[data-preview]')
  const nameInput = find<HTMLInputElement>('#music-name')
  nameInput.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); nameInput.blur() }
  }
  const win = find<HTMLButtonElement>('[data-win]'), background = find<HTMLButtonElement>('[data-bg]')
  const back = find<HTMLButtonElement>('[data-back]'), forward = find<HTMLButtonElement>('[data-forward]')
  const left = find<HTMLButtonElement>('[data-left]'), right = find<HTMLButtonElement>('[data-right]')
  const durationInput = find<HTMLInputElement>('#music-duration')
  const shorten = find<HTMLButtonElement>('[data-shorten]'), extend = find<HTMLButtonElement>('[data-extend]')
  let track: Song | undefined, layout: Awaited<ReturnType<typeof inspectAudio>>
  let loadJob: AbortController | undefined, playJob: AbortController | undefined
  let ctx: AudioContext | undefined, output: GainNode | undefined, player: ReturnType<typeof linkPlayer> | undefined
  let animation = 0, start = 0, head = 0, timer = 0
  let seconds = WIN_SECONDS
  let drag: { id: number; offset?: number } | undefined
  let segment = false
  let shareDone: ((error?: string) => void) | undefined

  templates.forEach(({ name, url }, index) => {
    find('[data-fill="' + index + '"]').onclick = () => {
      reset()
      input.value = url
      input.focus()
      const pos = url.indexOf('{id}')
      input.setSelectionRange(pos, pos + 4)
      linkNote.textContent = '已选中 {id}，直接输入或粘贴' + name + '的歌曲编号即可。'
    }
    const copy = find('[data-copy="' + index + '"]')
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(url)
        copy.textContent = '已复制'
        window.setTimeout(() => { copy.textContent = '复制' }, 1600)
      } catch {
        const range = document.createRange()
        range.selectNodeContents(copy.closest('.music-example')!.querySelector('code')!)
        const selection = window.getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
        feedback().textContent = '已选中模板，请手动复制。'
      }
    }
  })

  function slots() {
    win.disabled = prefs.victory.length >= MAX_VICTORY
    background.disabled = prefs.background.length >= MAX_BACKGROUND
    win.title = win.disabled ? '获胜音乐已满，移除一段后可继续添加' : ''
    background.title = background.disabled ? '背景歌单已满，移除一首后可继续添加' : ''
    find('.music-slots').innerHTML = (['background', 'victory'] as const).map(kind => {
      const bg = kind === 'background', list = prefs[kind]
      const label = bg ? '背景歌单' : '获胜音乐'
      const rows = list.map((song, i) => {
        const clip = prefs.victory[i]
        const name = escape(song.name || musicTitle(song.url))
        const range = bg ? time(song.duration) : clipRange(clip.start, clip.seconds)
        return `<div class="music-row">
          <button type="button" class="music-saved" data-edit="${i}" title="载入 ${name}">
            <span>${i + 1}</span><b>${name}</b><small>${range}</small></button>
          ${bg && list.length > 1 ? `<button type="button" class="quiet" data-up="${i}" aria-label="上移第 ${i+1} 首" ${i ? '' : 'disabled'}>↑</button>
            <button type="button" class="quiet" data-down="${i}" aria-label="下移第 ${i+1} 首" ${i+1 === list.length ? 'disabled' : ''}>↓</button>` : ''}
          <button type="button" class="quiet" data-rename="${i}" aria-label="修改${label}第 ${i+1} 项名称">改名</button>
          <button type="button" class="quiet" data-remove="${i}" aria-label="移除${label}第 ${i+1} 项">移除</button>
        </div>`
      }).join('')
      return `<section class="settings-card" data-list="${kind}">
        <label class="music-line toggle">
          <strong>${label} · ${list.length} / ${bg ? MAX_BACKGROUND : MAX_VICTORY}</strong>
          <input type="checkbox" role="switch" name="${kind}Enabled" aria-label="启用${label}">
        </label>
        <small></small>
        ${rows || '<b>' + (bg ? '游戏原声' : '未设置') + '</b>'}</section>`
    }).join('')
    for (const kind of ['background', 'victory'] as const) {
      const list = prefs[kind]
      const section = find('[data-list="' + kind + '"]')
      const key = kind === 'background' ? 'backgroundEnabled' : 'victoryEnabled'
      const toggle = section.querySelector<HTMLInputElement>('[role=switch]')!
      const status = section.querySelector('small')!
      const describe = () => {
        const bg = kind === 'background'
        status.textContent = toggle.checked ? (bg ? '循环播放' : '同步随机播放')
          : (bg && list.length ? '已关闭 · 播放游戏原声' : '已关闭')
      }
      toggle.checked = prefs[key]
      describe()
      toggle.onchange = () => {
        prefs[key] = toggle.checked
        describe()
        save(kind === 'victory')
      }
      section.onclick = event => {
        const target = (event.target as HTMLElement).closest('button')
        if (!target || target.disabled) return
        const { edit, remove, up, down, rename } = target.dataset
        if (edit !== undefined) {
          const song = list[Number(edit)]
          input.value = song.url
          void load(song)
          input.scrollIntoView({ block: 'center' })
          return
        }
        if (rename !== undefined) {
          renameSong(target.closest<HTMLElement>('.music-row')!, list[Number(rename)])
          return
        }
        if (remove !== undefined) {
          list.splice(Number(remove), 1)
          feedback().textContent = kind === 'victory' ? '已移除获胜片段。' : list.length ? '已从歌单移除。' : '已恢复游戏原声。'
        } else if (up !== undefined || down !== undefined) {
          const i = Number(up ?? down), j = up !== undefined ? i - 1 : i + 1
          const songs = prefs.background
          ;[songs[i], songs[j]] = [songs[j], songs[i]]
        } else return
        save(kind === 'victory')
        slots()
      }
    }
  }

  function renameSong(row: HTMLElement, song: Song) {
    row.innerHTML = `<input aria-label="修改音乐名" maxlength="${MUSIC_NAME_LENGTH}" autocomplete="off">
      <button type="button" class="secondary">保存</button><button type="button" class="quiet">取消</button>`
    const field = row.querySelector('input')!
    field.value = song.name ?? ''
    field.placeholder = musicTitle(song.url)
    const commit = () => {
      const name = field.value.trim()
      if (track?.url === song.url && nameInput.value === (song.name ?? '')) nameInput.value = name
      if (name) song.name = name
      else delete song.name
      save('start' in song)
      slots()
    }
    row.querySelector<HTMLButtonElement>('.secondary')!.onclick = commit
    row.querySelector<HTMLButtonElement>('.quiet')!.onclick = slots
    field.onkeydown = event => {
      if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
      event.stopPropagation()
      event.preventDefault()
      if (event.key === 'Enter') commit()
      else slots()
    }
    field.select()
  }

  function position(value: number) {
    if (!track) return
    head = Math.min(track.duration, Math.max(0, value))
    cursor.style.left = head / track.duration * 100 + '%'
    ruler.value = String(head)
    ruler.setAttribute('aria-valuetext', time(head))
    clock.textContent = time(head) + ' / ' + time(track.duration)
    back.disabled = ruler.disabled || head <= 0
    forward.disabled = ruler.disabled || head >= track.duration
  }

  function update(value: number, editing = false) {
    if (!track) return
    const max = Number(slider.max)
    start = Math.round(Math.max(0, Math.min(max, value || 0)) * 10) / 10
    slider.value = String(start)
    if (!editing) number.value = String(start)
    left.disabled = slider.disabled || start <= 0
    right.disabled = slider.disabled || start >= max
    windowBar.style.left = start / track.duration * 100 + '%'
    const range = clipRange(start, seconds)
    slider.setAttribute('aria-valuetext', range)
    find('#music-selection').textContent = range
  }

  function resize(value: number, editing = false) {
    if (!track) return
    const max = Number(durationInput.max)
    const desired = Number.isFinite(value) ? value : seconds
    seconds = Math.round(Math.max(MIN_WIN_SECONDS, Math.min(max, desired)) * 10) / 10
    if (!editing || value > max || value < 0) durationInput.value = String(seconds)
    shorten.disabled = seconds <= MIN_WIN_SECONDS
    extend.disabled = seconds >= max
    const ticks = Math.floor(track.duration * 10 + 1e-6) - Math.round(seconds * 10)
    slider.max = number.max = String(slider.disabled ? 0 : Math.max(0, ticks) / 10)
    windowBar.style.width = Math.min(100, seconds / track.duration * 100) + '%'
    update(start)
  }

  function seek(value: number) {
    if (!track || ruler.disabled) return
    const resume = segment && !!playJob
    if (segment) stop()
    position(Math.round(value * 10) / 10)
    if (player?.audio.readyState) player.audio.currentTime = head
    if (resume) void listen(false)
  }
  function move(event: PointerEvent) {
    if (!track || !drag || drag.id !== event.pointerId) return
    const x = event.clientX - strip.getBoundingClientRect().left - strip.clientLeft
    const scale = track.duration / strip.clientWidth
    if (drag.offset === undefined) {
      seek(x * scale)
      return
    }
    const value = (x - drag.offset) * scale
    const snapped = snapSelection(value, head, track.duration, strip.clientWidth, seconds)
    windowBar.classList.toggle('snapped', snapped !== undefined)
    update(snapped ?? value)
  }
  strip.onpointerdown = event => {
    if (event.button !== 0 || ruler.disabled || drag) return
    event.preventDefault()
    strip.setPointerCapture(event.pointerId)
    drag = { id: event.pointerId }
    if ((event.target as HTMLElement).closest('.music-lane')) {
      slider.focus({ preventScroll: true })
      const box = windowBar.getBoundingClientRect()
      const inside = event.target === windowBar || (event.clientX >= box.left && event.clientX <= box.right)
      drag.offset = inside ? event.clientX - box.left : box.width / 2
      if (inside) return
    } else ruler.focus({ preventScroll: true })
    move(event)
  }
  strip.onpointermove = move
  strip.onlostpointercapture = event => {
    if (drag?.id !== event.pointerId) return
    drag = undefined
    windowBar.classList.remove('snapped')
  }
  ruler.oninput = () => seek(ruler.valueAsNumber)
  slider.oninput = () => update(slider.valueAsNumber)
  number.oninput = () => { if (Number.isFinite(number.valueAsNumber)) update(number.valueAsNumber, true) }
  number.onchange = () => update(number.valueAsNumber)
  durationInput.oninput = () => resize(durationInput.valueAsNumber, true)
  durationInput.onchange = () => resize(durationInput.valueAsNumber)
  for (const field of [number, durationInput]) {
    field.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); field.blur() } }
  }
  shorten.onclick = () => resize(seconds - .1)
  extend.onclick = () => resize(seconds + .1)
  left.onclick = () => update(start - .1)
  right.onclick = () => update(start + .1)
  back.onclick = () => seek(head - .1)
  forward.onclick = () => seek(head + .1)

  function stop(pause = false, error?: string) {
    const done = shareDone
    shareDone = undefined
    playJob?.abort()
    playJob = undefined
    clearTimeout(timer)
    cancelAnimationFrame(animation)
    if (pause && player && !segment) {
      player.audio.pause()
    } else {
      player?.dispose()
      player = undefined
    }
    segment = false
    play.textContent = '播放'
    play.setAttribute('aria-pressed', 'false')
    preview.textContent = '试听片段'
    done?.(error)
  }

  async function listen(clip: boolean, shared?: MusicItem, done?: (error?: string) => void) {
    const song = shared ?? track
    if (!song) return
    if (shared || clip || segment) stop()
    shareDone = done
    if (!shared && !clip && head >= song.duration) position(0)
    const cut = shared && 'start' in shared ? shared : undefined
    const from = shared ? cut?.start ?? 0 : clip ? start : head
    const length = shared ? cut?.seconds ?? WIN_SECONDS : seconds
    const job = playJob = new AbortController()
    segment = clip
    if (!shared) {
      play.textContent = '暂停'
      play.setAttribute('aria-pressed', 'true')
      if (clip) preview.textContent = '停止试听'
    }
    const fail = (message: string) => {
      if (job.signal.aborted) return
      stop(false, message)
      if (!shared) note.textContent = message
    }
    const failed = () => fail('无法试听，请检查链接或换一个允许外部播放的音源。')
    try {
      ctx ??= new AudioContext()
      void ctx.resume()
      // Keep the continuous player across pauses. Only the one-shot preview
      // uses the same bounded request and fade as the in-game victory cue.
      const media = clip ? await clipMedia({ url: song.url, start: from, seconds: length }, job.signal, shared ? undefined : layout)
        : { url: song.url, offset: 0 }
      if (job.signal.aborted) return
      if (!output) {
        output = ctx.createGain()
        output.connect(ctx.destination)
      }
      const volume = output.gain.value = prefs.volume * prefs.musicVolume
      const stream = player ??= linkPlayer(ctx, output, media, () => volume)
      const audio = stream.audio
      const finish = () => {
        if (job.signal.aborted) return
        if (!shared) position(clip ? from + length : song.duration)
        stop()
      }
      audio.onloadedmetadata = () => {
        const offset = clip ? media.offset : shared ? 0 : head
        if (offset) audio.currentTime = offset
      }
      audio.onended = finish
      audio.onerror = failed
      audio.onplaying = () => {
        if (job.signal.aborted || audio.seeking) return
        if (audio.currentTime + .1 < (clip ? media.offset : shared ? 0 : head)) {
          fail('此音源无法跳转到选定位置，请更换链接或选择从头播放。')
          return
        }
        if (clip) {
          const left = Math.max(0, media.offset + length - audio.currentTime)
          clipEnvelope(stream.gain.gain, ctx!.currentTime, ctx!.currentTime + left, length)
          clearTimeout(timer)
          timer = window.setTimeout(finish, left * 1000)
        }
        if (shared) return
        const draw = () => {
          if (!audio.seeking) position(clip ? from + Math.max(0, audio.currentTime - media.offset) : audio.currentTime)
          animation = requestAnimationFrame(draw)
        }
        cancelAnimationFrame(animation)
        draw()
      }
      await audio.play()
    } catch { failed() }
  }
  play.onclick = () => playJob ? stop(true) : void listen(false)
  preview.onclick = () => segment ? stop() : void listen(true)
  background.onclick = () => {
    if (!track || prefs.background.length >= MAX_BACKGROUND) return
    if (hasMusic(prefs, track)) {
      note.textContent = '这首歌已在背景歌单中。'
      return
    }
    stop()
    prefs.background.push({ ...track, name: nameInput.value.trim() || undefined })
    save(false)
    slots()
    note.textContent = '已加入背景歌单，排在第 ' + prefs.background.length + ' 首。'
  }
  win.onclick = () => {
    if (!track || track.duration < MIN_WIN_SECONDS) return
    const list = prefs.victory
    if (list.length >= MAX_VICTORY) return
    if (hasMusic(prefs, { ...track, start, seconds })) {
      note.textContent = '这个片段已在获胜音乐中。'
      return
    }
    stop()
    list.push({ ...track, start, seconds, name: nameInput.value.trim() || undefined })
    save(true)
    slots()
    note.textContent = '已保存到获胜音乐槽位 ' + list.length + '。'
  }

  function reset() {
    const previous = loadJob
    loadJob = undefined
    previous?.abort()
    stop()
    track = layout = drag = undefined
    tools.hidden = true
  }
  async function load(selected?: Song & { start?: number; seconds?: number }) {
    reset()
    if (/\{id\}|%7Bid%7D/i.test(input.value)) {
      linkNote.textContent = '请先把 {id} 替换为歌曲编号。'
      return
    }
    const url = musicUrl(input.value)
    if (!url || (location.protocol === 'https:' && url.startsWith('http:'))) {
      linkNote.textContent = '请输入有效的 HTTPS 音频直链。'
      return
    }
    const job = loadJob = new AbortController()
    const timeout = window.setTimeout(() => job.abort(), 15000)
    linkNote.textContent = '正在读取音频时长…'
    try {
      const index = await inspectAudio(url, job.signal)
      if (job.signal.aborted) throw new Error()
      const { duration, seekable } = index?.duration
        ? { duration: index.duration, seekable: true } : await metadata(url, job.signal)
      if (job.signal.aborted || !Number.isFinite(duration) || duration <= 0 || duration > 86400) throw new Error()
      layout = index
      track = { url, duration }
      examples.open = false
      tools.hidden = false
      nameInput.value = selected?.name ?? ''
      nameInput.placeholder = musicTitle(url)
      find('.music-ticks span:last-child').textContent = time(duration)
      const short = duration < MIN_WIN_SECONDS
      for (const el of form.querySelectorAll<HTMLElement>('#music-clip,.music-lane,.music-clip-controls')) el.hidden = short
      ruler.disabled = slider.disabled = number.disabled = !seekable
      durationInput.disabled = short
      ruler.max = String(duration)
      durationInput.max = String(Math.min(WIN_SECONDS, Math.floor(duration * 10 + 1e-6) / 10))
      find('.music-ticks span:nth-child(2)').textContent = !seekable ? (short ? '音源无法跳转' : '音源无法跳转，仅可从头选取片段')
        : short ? '拖动刻度定位' : '上方刻度定位，选框两端可吸附白线'
      start = selected?.start ?? 0
      resize(selected?.seconds ?? WIN_SECONDS)
      position(start)
      note.textContent = new URL(url).host
      linkNote.textContent = short ? '不足 0.1 秒，仅可用作背景音乐。' : shareableMusic(url, location.origin)
        ? '候选链接会发给房主，抽中的片段链接会发给全房间。请使用可公开分享的链接。'
        : '此链接仅供单机使用。联机获胜音乐需要公开的 HTTPS 直链。'
    } catch {
      if (loadJob === job) linkNote.textContent = '无法读取音频，请使用可直接播放的音频文件链接，检查格式及访问权限。'
    } finally { clearTimeout(timeout) }
  }
  input.oninput = event => {
    reset()
    if (!input.value) examples.open = true
    linkNote.textContent = input.value ? '粘贴音频链接，或按回车载入。' : ''
    if ((event as InputEvent).inputType === 'insertFromPaste') void load()
  }
  form.onsubmit = e => { e.preventDefault(); void load() }
  const onHidden = () => { if (document.hidden) stop() }
  document.addEventListener('visibilitychange', onHidden)
  slots()
  const disposeShare = musicShare(form, prefs, {
    current: () => {
      if (!track) return []
      const song = { ...track, name: nameInput.value.trim() || undefined }
      return song.duration >= MIN_WIN_SECONDS ? [song, { ...song, start, seconds }] : [song]
    },
    describe: song => ({
      name: song.name || musicTitle(song.url),
      range: 'start' in song ? clipRange(song.start, song.seconds) : time(song.duration),
    }),
    play: (song, done) => void listen('start' in song, song, done),
    stop: () => stop(),
    save: victory => { save(victory); slots() },
  }, incoming)
  return () => {
    disposeShare()
    document.removeEventListener('visibilitychange', onHidden)
    reset()
    void ctx?.close()
  }
}

function metadata(url: string, signal: AbortSignal) {
  return new Promise<{ duration: number; seekable: boolean }>((resolve, reject) => {
    const audio = new window.Audio()
    audio.preload = 'metadata'
    const finish = () => {
      audio.onloadedmetadata = audio.onerror = null
      signal.removeEventListener('abort', finish)
      if (Number.isFinite(audio.duration) && !signal.aborted) {
        resolve({ duration: audio.duration, seekable: audio.seekable.length > 0 && audio.seekable.end(0) > 0 })
      } else reject(new Error('No audio duration'))
      audio.removeAttribute('src')
      audio.load()
    }
    signal.addEventListener('abort', finish)
    audio.onloadedmetadata = audio.onerror = finish
    audio.src = url
  })
}
