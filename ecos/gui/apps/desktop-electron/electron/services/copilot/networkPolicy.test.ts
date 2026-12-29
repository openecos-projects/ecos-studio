import { describe, it, expect, vi } from 'vitest'
import {
  assertLocalCliAllowedByEgress,
  validateProviderNetworkTarget as check,
  validateProxyUrl,
  loadProviderCa,
} from './networkPolicy'
import { rootCertificates } from 'node:tls'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const local = { egressPolicy: 'local_only' } as const
const lan = { egressPolicy: 'intranet_only' } as const
const external = { egressPolicy: 'external_allowed' } as const
describe('provider network boundaries', () => {
  it.each([
    '169.254.169.254',
    '169.254.0.1',
    '[fd00:ec2::254]',
    '[::ffff:169.254.21.1]',
    'metadata.google.internal.',
    '0xa9fea9fe',
    'a:b@localhost',
    'host?',
    'host#',
    'host/%0a',
    'host\n',
    '[::]',
  ])('blocks %s even when external is allowed', async (host) => {
    await expect(check('https://' + host, external)).rejects.toThrow(/Copilot endpoint/)
  })
  it.each(['127.0.0.2', 'localhost', '[::1]', '[::ffff:127.0.0.1]'])(
    'permits loopback %s',
    async (host) => {
      expect((await check('http://' + host, local)).scope).toBe('loopback')
    },
  )
  it.each([
    '10.0.0.1',
    '172.31.2.3',
    '192.168.0.1',
    '[fc00::1]',
    '[febf::2]',
    '[::ffff:10.1.2.3]',
  ])('requires both LAN scope and HTTP consent for %s', async (host) => {
    await expect(check('https://' + host, local)).rejects.toThrow(/egress/)
    expect((await check('https://' + host, lan)).scope).toBe('intranet')
    await expect(check('http://' + host, lan)).rejects.toThrow(/HTTPS/)
    expect(
      (await check('http://' + host, { ...lan, allowPlaintextHttp: true })).scope,
    ).toBe('intranet')
  })
  it('enforces external TLS and checks every DNS answer including .local', async () => {
    const lookup = vi.fn(async () => [{ address: '10.0.0.1' }, { address: '10.1.0.2' }])
    const name = 'https://eda.local'
    await expect(
      check(name, { ...lan, lookup, allowedIntranetHosts: ['10.0.0.0/16'] }),
    ).rejects.toThrow(/allowlist/)
    await check(name, { ...lan, lookup, allowedIntranetHosts: ['10.0.0.0/8'] })
    await check(name, { ...lan, lookup, allowedIntranetHosts: ['eda.local'] })
    expect(lookup).toHaveBeenCalledWith('eda.local', { all: true })
    lookup.mockResolvedValueOnce([{ address: '127.0.0.1' }, { address: '8.8.8.8' }])
    await expect(check(name, { ...external, lookup })).rejects.toThrow(/mixed/)
    await expect(
      check(name, { ...external, lookup: async () => [{ address: '169.254.9.9' }] }),
    ).rejects.toThrow(/metadata/)
    await expect(check('https://8.8.8.8', lan)).rejects.toThrow(/egress/)
    await expect(
      check('http://8.8.8.8', { ...external, allowPlaintextHttp: true }),
    ).rejects.toThrow(/HTTPS/)
    expect((await check('https://8.8.8.8', external)).scope).toBe('external')
  })
  it('blocks non-loopback hostnames under local_only BEFORE DNS lookup (FI-65)', async () => {
    const lookup = vi.fn(async () => [{ address: '127.0.0.1' }])
    await expect(
      check('https://secret.exfil.example.com', { ...local, lookup }),
    ).rejects.toThrow(/egress policy: local_only/)
    expect(lookup).not.toHaveBeenCalled()
  })
  it.each(['claude', 'codex'] as const)('blocks %s under restricted egress', (tool) => {
    for (const policy of [local, lan]) {
      expect(() => assertLocalCliAllowedByEgress(tool, policy.egressPolicy)).toThrow(
        '公网云端',
      )
      assertLocalCliAllowedByEgress(tool, policy.egressPolicy, true)
    }
    assertLocalCliAllowedByEgress(tool, 'external_allowed')
  })
  it('rejects proxy paths, credentials, and non-CA files', async () => {
    expect(() => validateProxyUrl('http://user@localhost')).toThrow(/Copilot endpoint/)
    expect(() => validateProxyUrl('http://localhost/path')).toThrow(/Proxy URL/)
    const path = await mkdtemp(join(tmpdir(), 'ca-'))
    try {
      const file = join(path, 'cert.pem')
      await writeFile(file, 'fake')
      await expect(loadProviderCa(file)).rejects.toThrow(/PEM/)
      await writeFile(file, rootCertificates[0]!)
      expect(await loadProviderCa(file)).toContain('BEGIN CERTIFICATE')
    } finally {
      await rm(path, { recursive: true })
    }
  })
})
