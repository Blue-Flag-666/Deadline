type Part = { blob: Blob; offset: number }
type Layout = { duration?: number; slice: (start: number, seconds: number, signal: AbortSignal) => Promise<Part | undefined> }

// Never buffer a full 200 response when a server ignores the byte range.
async function range(url: string, first: number, length: number, signal: AbortSignal) {
  const res = await fetch(url, { headers: { Range: 'bytes=' + first + '-' + (first + length - 1) },
    signal, credentials: 'omit', referrerPolicy: 'no-referrer' })
  const content = res.headers.get('Content-Range')?.match(/^bytes (\d+)-\d+\/(\d+)$/i)
  if (res.status !== 206 || !res.body || (content && Number(content[1]) !== first)
    || Number(res.headers.get('Content-Length')) > length) {
    await res.body?.cancel()
    return
  }
  const reader = res.body.getReader()
  const bytes = new Uint8Array(length)
  let size = 0
  while (size < length) {
    const { done, value } = await reader.read()
    if (done) break
    bytes.set(value.subarray(0, length - size), size)
    size += value.length
  }
  await reader.cancel()
  return { bytes: bytes.subarray(0, size), total: content ? Number(content[2]) : undefined }
}

const tag = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4))
const rates = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]

// MPEG-1 Layer III. Check multiple adjacent frames before assuming a constant
// byte rate. Variable-rate sources use the browser's own seek table instead.
function mp3Frame(bytes: Uint8Array, at: number) {
  if (bytes[at] !== 255 || (bytes[at + 1] & 254) !== 250) return
  const rate = [44100, 48000, 32000][(bytes[at + 2] >> 2) & 3]
  const bps = rates[bytes[at + 2] >> 4] * 125
  if (!rate || !bps) return
  const size = Math.floor(1152 * bps / rate) + ((bytes[at + 2] >> 1) & 1)
  return { rate, bps, size }
}

function mp3(url: string, bytes: Uint8Array, base: number, total?: number): Layout | undefined {
  const frame = mp3Frame(bytes, 0)
  if (!frame) return
  const { bps, rate } = frame
  const info = (bytes[3] >> 6) === 3 ? 21 : 36
  if (tag(bytes, info) === 'Xing' || tag(bytes, 36) === 'VBRI') return
  const hasInfo = tag(bytes, info) === 'Info'
  const skip = hasInfo ? frame.size : 0
  let delay = 0
  let duration = total ? (total - base - skip) / bps : undefined
  if (hasInfo && bytes.length >= info + 144) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
    const flags = view.getUint32(info + 4)
    if (flags & 1) {
      const samples = view.getUint32(info + 8) * 1152
      const gap = info + 8 + 4 + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0) + 21
      const lead = (bytes[gap] << 4) | (bytes[gap + 1] >> 4)
      const tail = ((bytes[gap + 1] & 15) << 8) | bytes[gap + 2]
      if (lead || tail) delay = (lead + 529) / rate
      duration = (samples - lead - tail) / rate
      if (total && Math.abs((total - base - skip) / bps - samples / rate) > .25) return
    }
  }
  for (let i = skip; i + 4 <= bytes.length;) {
    const next = mp3Frame(bytes, i)
    if (!next || next.rate !== rate || next.bps !== bps) return
    i += next.size
  }
  return { duration, async slice(start, seconds, signal) {
    // Include a few frames for the MP3 bit reservoir, then seek past them.
    const from = Math.floor(Math.max(0, start - .18) * bps)
    const length = Math.ceil((start + seconds + .1) * bps) - from
    const part = await range(url, base + skip + from, length, signal)
    if (!part) return
    const data = part.bytes
    for (let i = 0; i < Math.min(1500, data.length); i++) {
      const head = mp3Frame(data, i)
      if (head?.bps !== bps || head.rate !== rate || mp3Frame(data, i + head.size)?.bps !== bps) continue
      const offset = start + delay - (from + i) / bps
      if (offset < 0 || data.length - i < (offset + seconds - .05) * bps) return
      return { blob: new Blob([data.slice(i)], { type: 'audio/mpeg' }), offset }
    }
  } }
}

function wave(url: string, bytes: Uint8Array): Layout | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  if (tag(bytes, 8) !== 'WAVE' || tag(bytes, 12) !== 'fmt ' || bytes.length < 44 || view.getUint16(20, true) !== 1) return
  const rate = view.getUint32(24, true), align = view.getUint16(32, true)
  if (!rate || !align || rate * align > 768000) return
  for (let i = 12; i + 8 <= bytes.length;) {
    const size = view.getUint32(i + 4, true)
    const base = i + 8
    if (tag(bytes, i) === 'data') {
      return { duration: size / (rate * align), async slice(start, seconds, signal) {
        const length = Math.round(seconds * rate) * align
        const part = await range(url, base + Math.round(start * rate) * align, length, signal)
        if (part?.bytes.length !== length) return
        const header = bytes.slice(0, base)
        const patch = new DataView(header.buffer)
        patch.setUint32(4, base + length - 8, true)
        patch.setUint32(base - 4, length, true)
        return { blob: new Blob([header, part.bytes.slice()], { type: 'audio/wav' }), offset: 0 }
      } }
    }
    i = base + size + (size % 2)
  }
}

export async function inspectAudio(url: string, signal: AbortSignal): Promise<Layout | undefined> {
  try {
    const head = await range(url, 0, 8192, signal)
    if (!head) return
    const { bytes, total } = head
    if (tag(bytes, 0) === 'RIFF') return wave(url, bytes)
    let base = 0
    if (tag(bytes, 0).startsWith('ID3') && bytes.length >= 10) {
      base = 10 + bytes.subarray(6, 10).reduce((n, byte) => n * 128 + (byte & 127), 0)
      if (base > 16 * 1024 * 1024) return
    }
    const frames = base + 4096 > bytes.length && base ? (await range(url, base, 8192, signal))?.bytes : bytes.subarray(base)
    if (frames) return mp3(url, frames, base, total)
  } catch { /* CORS or no byte serving: fall back to the media element. */ }
}
