import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { AppInfoService } from './appInfoService'

class FakeChild extends EventEmitter {
  readonly stdout = new EventEmitter()
  readonly stderr = new EventEmitter()
}

function createSpawnHarness() {
  const children: FakeChild[] = []
  const spawn = vi.fn(() => {
    const child = new FakeChild()
    children.push(child)
    return child as never
  })

  return {
    children,
    spawn,
  }
}

async function flushAsyncWork(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

describe('AppInfoService', () => {
  it('reads the ECC identity from the current 9T runtime protocol', async () => {
    const harness = createSpawnHarness()
    const service = new AppInfoService({
      appVersionProvider: () => '0.1.0-alpha.9',
      spawn: harness.spawn,
    })
    const payload = {
      schema_version: 2,
      version: '0.1.0a12',
      commit: 'a'.repeat(40),
      cli_protocol_version: 2,
      workspace_schema_version: 3,
      pdk_schema: 'ics55-v2',
      supported_pdk_profiles: ['ics55-9t-lite', 'ics55-9t-standard', 'ics55-9t-full'],
    }
    const versions = service.getVersions()
    const fingerprint = service.priorsFingerprint()
    for (const child of harness.children) {
      child.stdout.emit('data', JSON.stringify(payload))
      child.emit('close', 0, null)
    }

    await flushAsyncWork()
    expect(harness.spawn).toHaveBeenLastCalledWith('ecc', ['version'], expect.any(Object))
    harness.children[2].stdout.emit(
      'data',
      'ecc 0.1.0a12\necc_tools 2.3.4\nruntime ECC CLI\nplaceopt 1.2.3\n',
    )
    harness.children[2].emit('close', 0, null)
    await expect(versions).resolves.toEqual({
      ecc: payload.version,
      placeopt: '1.2.3',
      eccTools: '2.3.4',
      gui: '0.1.0-alpha.9',
      runtime: 'ECC CLI',
    })
    await expect(fingerprint).resolves.toEqual({
      eccVersion: payload.version,
      buildCommit: payload.commit,
    })
  })

  it('retains structured versions and ignores unavailable engines', async () => {
    const { children, spawn } = createSpawnHarness()
    const versions = new AppInfoService({
      appVersionProvider: () => '1',
      spawn,
    }).getVersions()
    children[0].stdout.emit(
      'data',
      JSON.stringify({
        version: '2',
        ecc_tools_bin: '3',
        placeopt: '4',
        dreamplace: 'unknown',
      }),
    )
    children[0].emit('close', 0)
    await expect(versions).resolves.toEqual({
      gui: '1',
      ecc: '2',
      eccTools: '3',
      placeopt: '4',
      runtime: 'ECC CLI',
    })
    expect(spawn).toHaveBeenCalledOnce()
  })

  it('keeps ECC identity when the optional tool probe fails', async () => {
    const { children, spawn } = createSpawnHarness()
    const versions = new AppInfoService({
      appVersionProvider: () => '1',
      spawn,
    }).getVersions()
    children[0].stdout.emit('data', JSON.stringify({ version: '2', placeopt: '4' }))
    children[0].emit('close', 0)
    await flushAsyncWork()
    children[1].emit('close', 1)
    await expect(versions).resolves.toMatchObject({
      ecc: '2',
      eccTools: 'unknown',
      placeopt: '4',
    })
  })

  it('returns local GUI and structured ECC component versions through the CLI', async () => {
    const harness = createSpawnHarness()
    const service = new AppInfoService({
      appVersionProvider: () => '0.1.0-alpha.6',
      env: { PATH: '/usr/bin' },
      spawn: harness.spawn,
    })
    const promise = service.getVersions()

    expect(harness.spawn).toHaveBeenCalledWith(
      'ecc',
      ['version', '--json'],
      expect.objectContaining({
        env: { PATH: '/usr/bin' },
      }),
    )

    harness.children[0].stdout.emit(
      'data',
      JSON.stringify({
        schema_version: 1,
        runtime: 'ECC CLI',
        ecc: '0.1.0a5',
        dreamplace: '0.1.0a3',
        ecc_tools: '0.1.0a2',
      }),
    )
    harness.children[0].emit('close', 0, null)

    await expect(promise).resolves.toEqual({
      dreamplace: '0.1.0a3',
      ecc: '0.1.0a5',
      eccTools: '0.1.0a2',
      gui: '0.1.0-alpha.6',
      runtime: 'ECC CLI',
    })
  })

  it('falls back to legacy ecc --version when structured discovery fails', async () => {
    const harness = createSpawnHarness()
    const service = new AppInfoService({
      appVersionProvider: () => '0.1.0-alpha.6',
      spawn: harness.spawn,
    })
    const promise = service.getVersions()

    harness.children[0].emit('close', 2, null)
    await flushAsyncWork()

    expect(harness.spawn).toHaveBeenLastCalledWith(
      'ecc',
      ['--version'],
      expect.any(Object),
    )

    harness.children[1].stdout.emit('data', 'ecc 0.1.0a5\n')
    harness.children[1].emit('close', 0, null)

    await expect(promise).resolves.toMatchObject({
      ecc: '0.1.0a5',
      eccTools: 'unknown',
      runtime: 'ECC CLI',
    })
  })

  it('falls back to legacy ecc --version when structured stdout is invalid JSON', async () => {
    const harness = createSpawnHarness()
    const service = new AppInfoService({
      appVersionProvider: () => '0.1.0-alpha.6',
      spawn: harness.spawn,
    })
    const promise = service.getVersions()

    harness.children[0].stdout.emit('data', 'not json\n')
    harness.children[0].emit('close', 0, null)
    await flushAsyncWork()

    expect(harness.spawn).toHaveBeenLastCalledWith(
      'ecc',
      ['--version'],
      expect.any(Object),
    )

    harness.children[1].stdout.emit('data', 'ecc 0.1.0a5\n')
    harness.children[1].emit('close', 0, null)

    await expect(promise).resolves.toMatchObject({
      ecc: '0.1.0a5',
      runtime: 'ECC CLI',
    })
  })

  it('falls back to legacy ecc --version when structured stdout is not an object', async () => {
    const harness = createSpawnHarness()
    const service = new AppInfoService({
      appVersionProvider: () => '0.1.0-alpha.6',
      spawn: harness.spawn,
    })
    const promise = service.getVersions()

    harness.children[0].stdout.emit('data', '[]')
    harness.children[0].emit('close', 0, null)
    await flushAsyncWork()

    expect(harness.spawn).toHaveBeenLastCalledWith(
      'ecc',
      ['--version'],
      expect.any(Object),
    )

    harness.children[1].stdout.emit('data', 'ecc 0.1.0a5\n')
    harness.children[1].emit('close', 0, null)

    await expect(promise).resolves.toMatchObject({
      ecc: '0.1.0a5',
      runtime: 'ECC CLI',
    })
  })

  it('defaults missing structured fields without rejecting version discovery', async () => {
    const harness = createSpawnHarness()
    const service = new AppInfoService({
      appVersionProvider: () => '0.1.0-alpha.6',
      spawn: harness.spawn,
    })
    const promise = service.getVersions()

    harness.children[0].stdout.emit(
      'data',
      JSON.stringify({
        schema_version: 1,
        ecc: '0.1.0a5',
      }),
    )
    harness.children[0].emit('close', 0, null)

    await expect(promise).resolves.toEqual({
      ecc: '0.1.0a5',
      eccTools: 'unknown',
      gui: '0.1.0-alpha.6',
      runtime: 'ECC CLI',
    })
  })

  it('returns unknown component versions when structured and legacy discovery fail', async () => {
    const harness = createSpawnHarness()
    const service = new AppInfoService({
      appVersionProvider: () => '0.1.0-alpha.6',
      spawn: harness.spawn,
    })
    const promise = service.getVersions()

    harness.children[0].emit('error', new Error('not found'))
    await flushAsyncWork()
    harness.children[1].emit('close', 127, null)

    await expect(promise).resolves.toMatchObject({
      ecc: 'unknown',
      eccTools: 'unknown',
      runtime: 'ECC CLI',
    })
  })

  it('refreshes the runtime command and environment for each lookup', async () => {
    const harness = createSpawnHarness()
    const envProvider = vi
      .fn()
      .mockResolvedValueOnce({ PATH: '/runtime/v1' })
      .mockResolvedValueOnce({ PATH: '/runtime/v2' })
    const resolveCommand = vi
      .fn()
      .mockResolvedValueOnce('/runtime/v1/ecc')
      .mockResolvedValueOnce('/runtime/v2/ecc')
    const service = new AppInfoService({
      appVersionProvider: () => '0.1.0-alpha.6',
      envProvider,
      resolveCommand,
      spawn: harness.spawn,
    })

    const first = service.getVersions()
    await flushAsyncWork()
    harness.children[0].stdout.emit('data', JSON.stringify({ ecc: '0.1.0a12' }))
    harness.children[0].emit('close', 0, null)
    await first

    const second = service.getVersions()
    await flushAsyncWork()
    harness.children[1].stdout.emit('data', JSON.stringify({ ecc: '0.1.0a13' }))
    harness.children[1].emit('close', 0, null)
    await second

    expect(harness.spawn).toHaveBeenNthCalledWith(
      1,
      '/runtime/v1/ecc',
      ['version', '--json'],
      expect.objectContaining({ env: { PATH: '/runtime/v1' } }),
    )
    expect(harness.spawn).toHaveBeenNthCalledWith(
      2,
      '/runtime/v2/ecc',
      ['version', '--json'],
      expect.objectContaining({ env: { PATH: '/runtime/v2' } }),
    )
  })

  it('does not fall back to a host ECC command when the runtime is unresolved', async () => {
    const harness = createSpawnHarness()
    const service = new AppInfoService({
      appVersionProvider: () => '0.1.0-alpha.6',
      resolveCommand: () => null,
      spawn: harness.spawn,
    })

    await expect(service.getVersions()).resolves.toMatchObject({
      ecc: 'unknown',
      runtime: 'ECC CLI',
    })
    expect(harness.spawn).not.toHaveBeenCalled()
  })
})
