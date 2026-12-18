import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { X509Certificate } from 'node:crypto'
import { constants, open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { AiEgressPolicy } from '@ecos/ai-core'

type Scope = 'loopback' | 'intranet' | 'external'
export interface NetworkOptions {
  egressPolicy: AiEgressPolicy
  allowPlaintextHttp?: boolean
  allowedIntranetHosts?: readonly string[]
  lookup?: (
    name: string,
    options: { all: true },
  ) => Promise<readonly { address: string; family?: number }[]>
  customCaCertPath?: string
  proxyUrl?: string
}

function normalize(ip: string) {
  if (!isIP(ip) || ip.includes('%')) throw Error('Invalid Copilot endpoint IP')
  if (isIP(ip) === 4) return ip
  const canonical = new URL('http://[' + ip + ']/').hostname.slice(1, -1)
  const mapped = /^::ffff:([a-f\d]+):([a-f\d]+)$/.exec(canonical)
  if (!mapped) return canonical
  const [a, b] = mapped.slice(1).map((n) => parseInt(n, 16)) as [number, number]
  return [a >> 8, a & 255, b >> 8, b & 255].join('.')
}
function scopeOf(address: string): Scope {
  const ip = normalize(address)
  if (/^169\.254\.|^fd00:ec2::254$/.test(ip))
    throw Error('Copilot endpoint blocked: metadata or link-local address.')
  if (/^(?:0\.|::[a-f\d]+:|::$|ff[0-9a-f]{2}:|(?:22[4-9]|23\d|24\d|25[0-5])\.)/.test(ip))
    throw Error('Invalid Copilot endpoint address.')
  if (ip === '::1' || ip.startsWith('127.')) return 'loopback'
  if (
    /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|f[cd][\da-f]{2}:|fe[89ab][\da-f]:)/.test(
      ip,
    )
  )
    return 'intranet'
  return 'external'
}
export function hostname(url: URL) {
  return url.hostname.replace(/^\[|\]$|\.$/g, '')
}
export function parseEndpoint(value: string) {
  if (
    !/^https?:\/\/[^/]/i.test(value) ||
    /[?#\s\p{Cc}\\]|%(?:0[\da-f]|1[\da-f]|7f)|^https?:\/\/[^/]*@/iu.test(value)
  )
    throw Error('Invalid Copilot endpoint URL.')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw Error('Invalid Copilot endpoint URL.')
  }
  const host = hostname(url)
  if (
    !host ||
    url.username ||
    url.password ||
    /(^|\.)metadata\.google\.internal\.*$/i.test(host)
  )
    throw Error('Copilot endpoint blocked: credentials or metadata.')
  if (isIP(host)) scopeOf(host)
  return url
}
export function isLoopback(url: URL) {
  const host = hostname(url)
  return host === 'localhost' || (!!isIP(host) && scopeOf(host) === 'loopback')
}
function matches(rule: string, host: string, ip: string) {
  if (rule.toLowerCase() === host) return true
  const [base, bits, extra] = rule.split('/')
  if (!base || extra !== undefined || !isIP(base) || isIP(base) !== isIP(ip)) return false
  const type = isIP(ip) === 4 ? 'ipv4' : 'ipv6'
  if (bits === undefined) return normalize(base) === ip
  if (!/^\d+$/.test(bits) || Number(bits) > (type === 'ipv4' ? 32 : 128)) return false
  const list = new BlockList()
  list.addSubnet(base, Number(bits), type)
  return list.check(ip, type)
}
export async function validateProviderNetworkTarget(
  endpoint: string,
  options: NetworkOptions,
) {
  const url = parseEndpoint(endpoint)
  const host = hostname(url)
  const policy = options.egressPolicy
  if (!['local_only', 'intranet_only', 'external_allowed'].includes(policy)) {
    throw Error('Copilot endpoint blocked by egress policy: ' + policy)
  }
  // Enforce local_only BEFORE any DNS lookup to prevent DNS exfiltration side-channels (FI-65).
  if (policy === 'local_only' && !isLoopback(url)) {
    throw Error('Copilot endpoint blocked by egress policy: ' + policy)
  }
  const resolved = isIP(host)
    ? [{ address: host }]
    : host === 'localhost' && !options.lookup
      ? [{ address: '127.0.0.1' }]
      : options.lookup
        ? await options.lookup(host, { all: true })
        : await lookup(host, { all: true })
  const addresses = resolved.map(({ address }) => normalize(address))
  const address = addresses[0]
  if (!address) throw Error('Copilot endpoint has no addresses.')
  const scope = scopeOf(address)
  if (addresses.some((ip) => scopeOf(ip) !== scope))
    throw Error('Copilot endpoint blocked: mixed DNS scopes.')
  if (
    (host === 'localhost' && scope !== 'loopback') ||
    (host.endsWith('.local') && scope === 'external')
  )
    throw Error('Copilot endpoint DNS scope mismatch.')
  if (
    (scope !== 'loopback' && policy === 'local_only') ||
    (scope === 'external' && policy !== 'external_allowed')
  )
    throw Error('Copilot endpoint blocked by egress policy: ' + policy)
  const allowed = options.allowedIntranetHosts
  if (
    scope === 'intranet' &&
    allowed &&
    !addresses.every((ip) => allowed.some((rule) => matches(rule, host, ip)))
  )
    throw Error('Copilot endpoint is outside the intranet allowlist.')
  if (
    url.protocol === 'http:' &&
    scope !== 'loopback' &&
    !(scope === 'intranet' && options.allowPlaintextHttp === true)
  )
    throw Error('Copilot endpoint requires HTTPS. 内网 HTTP 需要明确授权。')
  return { url, scope, address, addresses }
}

export function assertLocalCliAllowedByEgress(
  tool: 'claude' | 'codex',
  policy: AiEgressPolicy,
  allowLocalCliUnderRestrictedEgress = false,
) {
  if (policy !== 'external_allowed' && allowLocalCliUnderRestrictedEgress !== true)
    throw Error(
      '本地 Claude/Codex CLI 默认将请求发往公网云端服务；在「仅本机/仅内网」数据策略下已阻止，请改用本机/内网模型或切换数据策略。 (' +
        tool +
        ')',
    )
}

export function validateProxyUrl(value: string) {
  const url = parseEndpoint(value)
  if (url.pathname !== '/') throw Error('Proxy URL must be an HTTP(S) origin.')
  return url
}
export async function loadProviderCa(path: string) {
  if (!isAbsolute(path)) throw Error('Expected absolute CA certificate path.')
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
  )
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > 1024 * 1024) throw Error('Invalid CA file.')
    const data = Buffer.alloc(info.size + 1)
    const { bytesRead } = await file.read(data)
    if (bytesRead !== info.size) throw Error('Invalid CA file.')
    const pem = data.toString('utf8', 0, bytesRead)
    const certs = pem.match(
      /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g,
    )
    if (!certs?.length || certs.some((cert) => !new X509Certificate(cert).ca))
      throw Error('Expected PEM CA certificate.')
    return certs.join('\n')
  } finally {
    await file.close()
  }
}
