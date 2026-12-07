import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CliSpawnLike } from './cliSelfCheck'
import { EccMcpDiscoveryService } from './eccMcpDiscoveryService'

class ProbeChild extends EventEmitter {
  stdout = new EventEmitter()
  stderr = new EventEmitter()
}

function createDiscovery({
  shimPath = '/home/demo/bin/ecos-ecc',
  durablePath = '/installed/bin/ecc',
  devPath = '/dev/bin/ecc',
  installedVersion = '1.2.3',
  spawn = vi.fn<CliSpawnLike>(() => {
    const child = new ProbeChild()
    queueMicrotask(() => child.emit('close', 0))
    return child
  }),
}: {
  shimPath?: string | null
  durablePath?: string | null
  devPath?: string | null
  installedVersion?: string | null
  spawn?: ReturnType<typeof vi.fn<CliSpawnLike>>
} = {}) {
  const status = vi.fn().mockResolvedValue({ shimPath, installedVersion })
  const resolveDurableEccExecutable = vi.fn(() => durablePath)
  const resolveEccExecutable = vi.fn(() => devPath)
  const service = new EccMcpDiscoveryService({
    cliInstallerService: { status },
    resolveDurableEccExecutable,
    resolveEccExecutable,
    spawn,
  })
  return { service, spawn, status, resolveDurableEccExecutable, resolveEccExecutable }
}

describe('ECC MCP discovery', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('prefers the external shim and probes it with a direct bounded spawn', async () => {
    const { service, spawn, resolveDurableEccExecutable, resolveEccExecutable } =
      createDiscovery()
    await expect(service.getStatus()).resolves.toEqual({
      availability: 'ready',
      command: '/home/demo/bin/ecos-ecc',
      commandSource: 'shim',
      eccVersion: '1.2.3',
      mcpSupported: true,
      detail: null,
      defaultCloudUrl: 'https://factory.openecos.com/eda',
      defaultTokenEnv: 'ECC_API_TOKEN',
    })
    expect(spawn).toHaveBeenCalledExactlyOnceWith(
      '/home/demo/bin/ecos-ecc',
      ['mcp', '--help'],
      expect.objectContaining({
        shell: false,
        timeout: 5000,
      }),
    )
    expect(resolveDurableEccExecutable).not.toHaveBeenCalled()
    expect(resolveEccExecutable).not.toHaveBeenCalled()
  })

  it('checks durable first, then development, and reads the version if unknown', async () => {
    const spawn = vi.fn<CliSpawnLike>((_command, args) => {
      const child = new ProbeChild()
      queueMicrotask(() => {
        if (args[0] === '--version') child.stdout.emit('data', Buffer.from('ecc 2.0.0a2'))
        child.emit('close', 0)
      })
      return child
    })
    const durable = createDiscovery({ shimPath: null })
    await expect(durable.service.getStatus()).resolves.toMatchObject({
      command: '/installed/bin/ecc',
      commandSource: 'durable',
    })
    expect(durable.resolveEccExecutable).not.toHaveBeenCalled()

    const dev = createDiscovery({
      shimPath: null,
      durablePath: null,
      installedVersion: null,
      spawn,
    })
    await expect(dev.service.getStatus()).resolves.toMatchObject({
      command: '/dev/bin/ecc',
      commandSource: 'dev',
      eccVersion: '2.0.0a2',
    })
  })

  it('reports missing CLI without starting a process', async () => {
    const { service, spawn } = createDiscovery({
      shimPath: null,
      durablePath: null,
      devPath: null,
    })
    await expect(service.getStatus()).resolves.toMatchObject({
      availability: 'missing_cli',
      command: null,
      commandSource: null,
      mcpSupported: false,
    })
    expect(spawn).not.toHaveBeenCalled()
  })

  it.each([
    ["Error: No such command 'mcp'.", 'unsupported_cli'],
    ["invalid choice: 'mcp' (choose from 'run')", 'unsupported_cli'],
    ['error while loading shared libraries', 'error'],
  ])('classifies nonzero help output %s', async (output, availability) => {
    const spawn = vi.fn<CliSpawnLike>(() => {
      const child = new ProbeChild()
      queueMicrotask(() => {
        child.stderr.emit('data', Buffer.from(output))
        child.emit('close', 2)
      })
      return child
    })
    const { service } = createDiscovery({ spawn })
    await expect(service.getStatus()).resolves.toMatchObject({
      availability,
      mcpSupported: false,
    })
  })

  it('reports a missing executable when spawning races with removal of the runtime', async () => {
    const spawn = vi.fn<CliSpawnLike>(() => {
      const child = new ProbeChild()
      queueMicrotask(() =>
        child.emit('error', Object.assign(new Error('missing'), { code: 'ENOENT' })),
      )
      return child
    })
    const { service } = createDiscovery({ spawn })
    await expect(service.getStatus()).resolves.toMatchObject({
      availability: 'missing_cli',
    })
  })

  it('times out when the child never closes', async () => {
    vi.useFakeTimers()
    const { service } = createDiscovery({
      spawn: vi.fn<CliSpawnLike>(() => new ProbeChild()),
    })
    const status = service.getStatus()
    await vi.advanceTimersByTimeAsync(5000)
    await expect(status).resolves.toMatchObject({
      availability: 'error',
      detail: 'The ECC MCP help check timed out after 5 seconds.',
    })
  })

  it('handles installer status and synchronous spawn failures', async () => {
    const { service, status } = createDiscovery({
      spawn: vi.fn<CliSpawnLike>(() => {
        throw new Error('spawn failed')
      }),
    })
    await expect(service.getStatus()).resolves.toMatchObject({ availability: 'error' })
    status.mockRejectedValueOnce(new Error('status failed'))
    await expect(service.getStatus()).resolves.toMatchObject({
      availability: 'error',
      command: null,
    })
  })
})
