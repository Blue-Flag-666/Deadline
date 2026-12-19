import { createRoomRuntime } from '../shared/rooms.mjs'
import { COMPACT_FRAME_PROTOCOL } from '../shared/wire.ts'

let rooms: ReturnType<typeof createRoomRuntime> | undefined

self.onmessage = ({ data: options, ports: [port] }: MessageEvent) => {
  if (!port) return
  const local = typeof options?.code === 'string'
  rooms ??= createRoomRuntime({ roomCode: options.code.slice(0, 6).toUpperCase() })
  const handlers = new Map<string, (message?: string) => void>()
  let queued = 0
  let buffered = 0
  let batches: Iterator<string> | undefined
  const deferred: string[] = []
  function post(text: string) {
    queued += text.length
    port.postMessage({ text })
  }
  // Only encode another page when the host tab has handed the previous data
  // to WebRTC and the data channel has room. Other seats keep simulating.
  function pump() {
    while (batches && queued + buffered < 96_000) {
      const next = batches.next()
      if (next.done) {
        batches = undefined
        for (const text of deferred) post(text)
        deferred.length = 0
      } else post(next.value)
    }
  }
  const client = {
    local,
    protocol: COMPACT_FRAME_PROTOCOL,
    readyState: 1,
    get bufferedAmount() { return batches ? Infinity : buffered + queued },
    on(event: string, handler: (message?: string) => void) { handlers.set(event, handler) },
    send(text: string) {
      if (batches) deferred.push(text)
      else post(text)
    },
    sendBatches(stream: Iterator<string>) { batches = stream; pump() },
    close(code?: number) {
      if (client.readyState !== 1) return
      client.readyState = 3
      port.postMessage({ close: code ?? 1000 })
      port.close()
      handlers.get('close')?.()
    },
  }
  rooms.connect(client)
  port.onmessage = ({ data }) => {
    if (typeof data === 'string' && data.length <= 16_384) {
      try { if (local || JSON.parse(data)?.kind !== 'create') handlers.get('message')?.(data) }
      catch { client.close() }
    }
    else if (typeof data?.buffered === 'number') {
      queued = Math.max(0, queued - data.received)
      buffered = data.buffered
      if (batches) pump()
    }
    else if (data?.close) client.close()
  }
}
