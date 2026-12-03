import { createRoomRuntime } from '../shared/rooms.mjs'
import { COMPACT_FRAME_PROTOCOL } from '../shared/wire.ts'

let rooms: ReturnType<typeof createRoomRuntime> | undefined

self.onmessage = ({ data: options, ports: [port] }: MessageEvent) => {
  if (!port) return
  const local = typeof options?.code === 'string'
  rooms ??= createRoomRuntime({ roomCode: options.code.slice(0, 6).toUpperCase() })
  const handlers = new Map<string, (message?: string) => void>()
  let queued = 0
  const client = {
    protocol: COMPACT_FRAME_PROTOCOL,
    readyState: 1,
    bufferedAmount: 0,
    on(event: string, handler: (message?: string) => void) { handlers.set(event, handler) },
    send(text: string) {
      queued += text.length
      client.bufferedAmount += text.length
      port.postMessage({ text })
    },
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
      client.bufferedAmount = data.buffered + queued
    }
    else if (data?.close) client.close()
  }
}
