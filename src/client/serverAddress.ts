export const SERVER_ADDRESS_KEY = 'deadline/server-address/v1'

// A scheme-less address follows the page's security context. Keep custom
// reverse-proxy paths intact and require brackets for an IPv6 port.
export function serverAddress(value: string, secure: boolean) {
  let address = value.trim()
  if (!address) throw new Error('请输入服务器地址')
  if (/^[0-9a-f:]+$/i.test(address) && address.split(':').length > 2) address = '[' + address + ']'
  if (!address.includes('://')) address = (secure ? 'wss://' : 'ws://') + address
  let url: URL
  try { url = new URL(address) }
  catch { throw new Error('服务器地址无效，IPv6 带端口时请使用 [地址]:端口') }
  if (url.protocol === 'https:') url.protocol = 'wss:'
  if (url.protocol === 'http:') url.protocol = 'ws:'
  if (!['ws:', 'wss:'].includes(url.protocol) || !url.hostname || url.username || url.password
      || /[?#\\\s]/.test(address) || address.length > 512) {
    throw new Error('请使用域名、IP 或 WebSocket 地址，不要包含密码或查询参数')
  }
  if (secure && url.protocol !== 'wss:') throw new Error('当前网页使用 HTTPS，请填写带有效证书的 wss:// 服务器地址')
  if (url.pathname === '/') url.pathname = '/ws'
  return url.href
}

export function roomInvite(params: URLSearchParams) {
  const server = params.get('server')
  return server !== null ? { server, code: params.get('room') ?? '' }
    : { server: undefined, code: params.get('peer') ?? '' }
}
