import { request as http } from 'node:http'
import { request as https } from 'node:https'
import { isIP, type Socket } from 'node:net'
import { connect } from 'node:tls'
import { Readable } from 'node:stream'
import {
  hostname,
  loadProviderCa,
  validateProviderNetworkTarget,
  validateProxyUrl,
  type NetworkOptions,
} from './networkPolicy'

type Target = Awaited<ReturnType<typeof validateProviderNetworkTarget>>

// Never ask a proxy to resolve a hostname. CONNECT uses the validated IP only.
function tunnel(proxy: Target, target: Target, signal: AbortSignal) {
  const ip = target.address
  const authority =
    (isIP(ip) === 6 ? '[' + ip + ']' : ip) + ':' + (target.url.port || 443)
  return new Promise<Socket>((resolve, reject) => {
    const send = proxy.url.protocol === 'https:' ? https : http
    const req = send(proxy.url, {
      method: 'CONNECT',
      rejectUnauthorized: true,
      path: authority,
      headers: { Host: authority },
      signal,
      agent: false,
      family: isIP(proxy.address),
      lookup: (_name, _opts, cb) => cb(null, proxy.address, isIP(proxy.address)),
    })
    req.once('error', reject)
    req.once('connect', (res, socket, head) => {
      if (res.statusCode !== 200 || head.length) {
        socket.destroy()
        reject(Error('Copilot proxy refused tunnel.'))
        return
      }
      resolve(socket)
    })
    req.end()
  })
}

export async function providerRequest(
  url: URL,
  options: NetworkOptions,
  init: RequestInit & { signal: AbortSignal },
  fetchImpl?: typeof fetch,
  allowAnonymousExternal = true,
  onTarget?: (local: boolean) => void,
) {
  const target = await validateProviderNetworkTarget(url.href, options)
  if (!allowAnonymousExternal && target.scope === 'external')
    throw Error('Configure a Copilot API key before sending a message.')
  const ca = options.customCaCertPath
    ? await loadProviderCa(options.customCaCertPath)
    : undefined
  let proxy: Target | undefined
  // Local LLMs stay on the validated direct socket (agent:false), even with a proxy configured.
  const local = target.scope !== 'external'
  onTarget?.(local)
  if (options.proxyUrl && !local) {
    validateProxyUrl(options.proxyUrl)
    if (url.protocol !== 'https:')
      throw Error('Proxy requires a non-loopback HTTPS provider.')
    proxy = await validateProviderNetworkTarget(options.proxyUrl, options)
  }
  init.signal.throwIfAborted()
  if (fetchImpl) return fetchImpl(url, { ...init, redirect: 'error' })
  const { signal, method, body } = init
  const socket = proxy ? await tunnel(proxy, target, signal) : undefined
  const host = hostname(url)
  // Keep the original hostname for Host, SNI and certificate checks, pin TCP to the approved address.
  return new Promise<Response>((resolve, reject) => {
    const send = socket || url.protocol === 'http:' ? http : https
    const req = send(
      {
        hostname: host,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname,
        method,
        rejectUnauthorized: true,
        signal,
        ca,
        headers: { ...Object.fromEntries(new Headers(init.headers)), Host: url.host },
        family: isIP(target.address),
        lookup: (_name, _opts, cb) => cb(null, target.address, isIP(target.address)),
        ...(socket
          ? {
              createConnection: () =>
                connect({
                  socket,
                  host,
                  servername: isIP(host) ? undefined : host,
                  ca,
                  rejectUnauthorized: true,
                }),
            }
          : { agent: false as const }),
      },
      (res) => {
        const status = res.statusCode ?? 500
        if (status >= 300 && status < 400) {
          res.destroy()
          reject(Error('Copilot redirects are blocked.'))
          return
        }
        if (status === 204 || status === 205) res.resume()
        resolve(
          new Response(
            status === 204 || status === 205
              ? null
              : (Readable.toWeb(res) as ReadableStream<Uint8Array>),
            { status, headers: { 'content-type': res.headers['content-type'] ?? '' } },
          ),
        )
      },
    )
    req.once('error', reject)
    req.end(typeof body === 'string' ? body : undefined)
  })
}
