import { MAX_BACKGROUND, MAX_VICTORY, shareableMusic, type Soundtrack } from '../shared/soundtrack.ts'
import { hasMusic, MUSIC_CODE_LIMIT, musicCode, musicShareLink, readMusicCode, type MusicItem } from './musicCode.ts'
import { siteRoot } from './site.ts'
import { escape } from './templates.ts'

type Hooks = {
  current: () => MusicItem[]
  describe: (song: MusicItem) => { name: string; range: string }
  play: (song: MusicItem, done: (error?: string) => void) => void
  stop: () => void
  save: (victory: boolean) => void
}

const kinds = ['background', 'victory'] as const
const limits = { background: MAX_BACKGROUND, victory: MAX_VICTORY }
const empty = (): Soundtrack => ({ background: [], victory: [] })

export function musicShare(form: HTMLElement, saved: Soundtrack, hooks: Hooks, incoming?: string) {
  const modal = document.createElement('dialog')
  modal.id = 'music-share'
  modal.setAttribute('aria-label', '音乐分享与导入')
  modal.innerHTML = `<div class="music-picker-head">
    <div role="group" aria-label="选择操作">
      <button type="button" data-export>分享音乐</button>
      <button type="button" data-import>导入音乐</button>
    </div>
    <button type="button" class="icon-button" data-dismiss aria-label="关闭音乐分享">×</button>
  </div>
  <div class="music-picker-code">
    <input id="music-code" type="text" maxlength="${MUSIC_CODE_LIMIT}" autocomplete="off" spellcheck="false" aria-label="音乐分享码或分享链接">
    <button type="button" class="secondary" data-clear>清空</button>
    <button type="button" class="secondary" data-copy-code>复制分享码</button>
    <button type="button" class="primary" data-copy-link>复制链接</button>
  </div>
  <div class="music-picker-list"></div>
  <div class="music-picker-footer">
    <small role="status" aria-live="polite"></small>
    <button type="button" class="primary" data-add>导入所选</button>
  </div>`
  form.append(modal)
  const button = (s: string) => modal.querySelector<HTMLButtonElement>(s)!
  const share = button('[data-export]'), receive = button('[data-import]'), add = button('[data-add]')
  const copyCode = button('[data-copy-code]'), copyLink = button('[data-copy-link]'), clear = button('[data-clear]')
  const field = modal.querySelector('input')!
  const rows = modal.querySelector<HTMLElement>('.music-picker-list')!
  const notice = modal.querySelector('small')!
  const open = form.querySelector<HTMLButtonElement>('[data-share-music]')!
  let importing = false, source = empty(), pasted = ''
  const selected = new Set<MusicItem>()
  let active: HTMLButtonElement | undefined

  function capacity(kind: keyof Soundtrack) {
    return limits[kind] - (importing ? saved[kind].length : 0)
  }
  function reason(song: MusicItem) {
    if (!shareableMusic(song.url, location.origin)) return '仅本机可用'
    if (importing && hasMusic(saved, song)) return '已添加'
    if (!capacity('start' in song ? 'victory' : 'background')) return '已满'
    return ''
  }
  function selection(): Soundtrack {
    return { background: source.background.filter(song => selected.has(song)),
      victory: source.victory.filter(song => selected.has(song)) }
  }
  function hint() {
    notice.textContent = importing ? '只添加勾选的音乐，保留原有歌单。' : '分享码包含音频直链，请只分享可以公开访问的音乐。'
  }
  function update() {
    const chosen = selection()
    if (!importing) field.value = musicCode(chosen, location.origin) ?? ''
    copyCode.disabled = copyLink.disabled = !field.value
    clear.disabled = !field.value
    add.disabled = selected.size === 0
    add.textContent = '导入所选' + (selected.size ? '（' + selected.size + '）' : '')
    for (const kind of kinds) {
      const section = rows.querySelector<HTMLElement>('[data-songs="' + kind + '"]')
      if (!section) continue
      const count = chosen[kind].length, available = capacity(kind)
      const enabled = source[kind].filter(item => !reason(item)).length
      const all = section.querySelector('button')!
      all.disabled = !enabled
      const limited = enabled > available && available > 0
      const full = count > 0 && count === Math.min(enabled, available)
      all.textContent = limited ? (full ? '取消选择' : '选满') : (full ? '取消全选' : '全选')
      section.querySelector('small')!.textContent = importing
        ? '已选 ' + count + ' · 剩余槽位 ' + (available - count) : '已选 ' + count + ' / ' + source[kind].length
      section.querySelectorAll('input').forEach((box, i) => {
        const song = source[kind][i]
        box.checked = selected.has(song)
        box.disabled = !!reason(song) || (!box.checked && count >= available)
      })
    }
    hint()
  }
  function preview(song: MusicItem, control: HTMLButtonElement) {
    const playing = active === control
    hooks.stop()
    if (playing) return
    hint()
    active = control
    control.textContent = '停止'
    control.setAttribute('aria-pressed', 'true')
    hooks.play(song, error => {
      control.textContent = '试听'
      control.setAttribute('aria-pressed', 'false')
      if (active === control) active = undefined
      if (error) notice.textContent = error
    })
  }
  function render(scrollTop = 0) {
    hooks.stop()
    selected.clear()
    rows.replaceChildren()
    for (const kind of kinds) {
      const songs = source[kind]
      if (!songs.length) continue
      const section = document.createElement('section')
      section.dataset.songs = kind
      section.innerHTML = `<div class="music-picker-group">
        <strong>${kind === 'background' ? '背景音乐' : '获胜片段'}</strong><small></small>
        <button type="button" class="quiet">全选</button></div>`
      section.querySelector('button')!.onclick = () => {
        const available = songs.filter(item => !reason(item))
        const count = Math.min(capacity(kind), available.length)
        const chosen = available.filter(song => selected.has(song))
        if (chosen.length === count) for (const song of chosen) selected.delete(song)
        else {
          const rest = available.filter(song => !selected.has(song))
          for (const song of rest.slice(0, count - chosen.length)) selected.add(song)
        }
        update()
      }
      for (const song of songs) {
        const { name, range } = hooks.describe(song)
        const status = reason(song) || (!importing && !hasMusic(saved, song) ? '编辑中' : '')
        const row = document.createElement('div')
        row.className = 'music-picker-item'
        const description = escape(name + ' ' + range)
        row.innerHTML = `<label><input type="checkbox" aria-label="选择 ${description}">
          <span><b>${escape(name)}</b><small>${escape(range)} · ${escape(new URL(song.url).host)}</small></span>
        </label>${status ? '<small>' + status + '</small>' : ''}
        <button type="button" class="secondary" aria-pressed="false" aria-label="试听 ${description}">试听</button>`
        row.querySelector('input')!.onchange = event => {
          if ((event.target as HTMLInputElement).checked) selected.add(song)
          else selected.delete(song)
          update()
        }
        const listen = row.querySelector('button')!
        listen.onclick = () => preview(song, listen)
        section.append(row)
      }
      rows.append(section)
    }
    if (!rows.childElementCount) {
      const hint = document.createElement('p')
      hint.textContent = !importing ? '载入一首音乐或添加到歌单后，就能选择要分享的歌曲和片段。'
        : pasted.trim() ? '分享码无效或包含不支持的音频链接，请检查后重新粘贴。'
        : '粘贴好友的分享码或链接后，可以逐条试听并选择要导入的音乐。'
      rows.append(hint)
    }
    rows.scrollTop = scrollTop
    update()
  }
  function changeMode(toImport: boolean) {
    importing = toImport
    share.setAttribute('aria-pressed', String(!toImport))
    receive.setAttribute('aria-pressed', String(toImport))
    clear.hidden = add.hidden = !toImport
    copyCode.hidden = copyLink.hidden = toImport
    field.readOnly = !toImport
    field.placeholder = toImport ? '粘贴分享码或分享链接' : '勾选音乐后自动生成分享码'
    field.value = toImport ? pasted : ''
    if (toImport) source = readMusicCode(pasted, location.origin) ?? empty()
    else {
      source = { background: [...saved.background], victory: [...saved.victory] }
      for (const song of hooks.current()) {
        if (hasMusic(source, song)) continue
        if ('start' in song) source.victory.unshift(song)
        else source.background.unshift(song)
      }
    }
    render()
  }
  function show(code?: string) {
    pasted = code ?? ''
    changeMode(code !== undefined)
    modal.showModal()
    if (importing) (pasted ? receive : field).focus()
  }
  const parse = () => {
    pasted = field.value
    source = readMusicCode(pasted, location.origin) ?? empty()
    render()
  }
  field.oninput = parse
  field.onclick = () => { if (field.readOnly) field.select() }
  field.onkeydown = event => { if (event.key === 'Enter') event.preventDefault() }
  clear.onclick = () => { field.value = ''; parse(); field.focus() }
  const copy = async (link: boolean) => {
    if (!field.value || importing) return
    const value = link ? musicShareLink(field.value, siteRoot) : field.value
    try {
      await navigator.clipboard.writeText(value)
      notice.textContent = link ? '已复制分享链接。' : '已复制分享码。'
    } catch { window.prompt(link ? '请复制分享链接' : '请复制分享码', value) }
  }
  copyCode.onclick = () => void copy(false)
  copyLink.onclick = () => void copy(true)
  share.onclick = () => { if (importing) changeMode(false) }
  receive.onclick = () => { if (!importing) changeMode(true); if (!pasted) field.focus() }
  add.onclick = () => {
    if (!importing || !selected.size) return
    const chosen = selection()
    const bg = chosen.background.length, win = chosen.victory.length
    if (bg > capacity('background') || win > capacity('victory')) return
    saved.background.push(...chosen.background)
    saved.victory.push(...chosen.victory)
    hooks.save(win > 0)
    render(rows.scrollTop)
    notice.textContent = '已导入 ' + [bg && bg + ' 首背景音乐', win && win + ' 段获胜音乐'].filter(Boolean).join('、') + '。'
  }
  open.onclick = () => show()
  button('[data-dismiss]').onclick = () => modal.close()
  modal.onclose = () => { if (active) hooks.stop() }
  if (incoming !== undefined) show(incoming)
  return () => { if (modal.open) modal.close(); modal.remove() }
}
