import { EventEmitter } from 'node:events'
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  findWorkspaceStepGds,
  isSupportedGdsPath,
  openGdsInKlayout,
  resolveKlayoutExecutable,
} from './klayoutService'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

describe('klayoutService', () => {
  it('recognizes supported GDS and OASIS extensions', () => {
    expect(isSupportedGdsPath('/work/gcd_harden.gds')).toBe(true)
    expect(isSupportedGdsPath('/work/gcd_harden.GDS.GZ')).toBe(true)
    expect(isSupportedGdsPath('/work/gcd.oas')).toBe(true)
    expect(isSupportedGdsPath('/work/gcd.def')).toBe(false)
  })

  it('finds Harden GDS output from flow.json step directory and prefers *_harden.gds', async () => {
    const ws = await makeTempDir('ecos-klayout-ws-')
    await mkdir(join(ws, 'home'), { recursive: true })
    await mkdir(join(ws, '21_harden_ecc', 'output'), { recursive: true })
    await writeFile(
      join(ws, 'home', 'flow.json'),
      JSON.stringify({
        schema_version: 3,
        steps: [{ name: 'harden', directory: '21_harden_ecc', state: 'Success' }],
      }),
    )
    await writeFile(join(ws, '21_harden_ecc', 'output', 'other.gds'), 'gds')
    await writeFile(join(ws, '21_harden_ecc', 'output', 'gcd_harden.gds'), 'gds')

    const found = await findWorkspaceStepGds(ws, 'harden')
    expect(found).toEqual({
      gdsPath: join(ws, '21_harden_ecc', 'output', 'gcd_harden.gds'),
      stepDirectory: '21_harden_ecc',
    })
  })

  it('returns null when step has no GDS output', async () => {
    const ws = await makeTempDir('ecos-klayout-empty-')
    await mkdir(join(ws, '21_harden_ecc', 'output'), { recursive: true })
    const found = await findWorkspaceStepGds(ws, 'harden')
    expect(found).toEqual({ gdsPath: null, stepDirectory: '21_harden_ecc' })
  })

  it('finds symlinked Harden GDS outputs inside output directory', async () => {
    const ws = await makeTempDir('ecos-klayout-symlink-')
    await mkdir(join(ws, '21_harden_ecc', 'output'), { recursive: true })
    const target = join(ws, 'real_harden.gds')
    await writeFile(target, 'gds')
    const linkPath = join(ws, '21_harden_ecc', 'output', 'chip_harden.gds')
    await symlink(target, linkPath)
    const found = await findWorkspaceStepGds(ws, 'harden')
    expect(found).toEqual({ gdsPath: linkPath, stepDirectory: '21_harden_ecc' })
  })

  it('resolves KLayout from KLAYOUT_BIN and rejects non-executable paths', async () => {
    const binDir = await makeTempDir('ecos-klayout-bin-')
    const bin = join(binDir, 'klayout')
    await writeFile(bin, '#!/bin/sh\nexit 0\n')
    await chmod(bin, 0o755)

    await expect(resolveKlayoutExecutable({ KLAYOUT_BIN: bin })).resolves.toBe(bin)
    await expect(
      resolveKlayoutExecutable({ KLAYOUT_BIN: join(binDir, 'missing') }),
    ).rejects.toThrow('KLAYOUT_BIN is not an executable file')
  })

  it('spawns KLayout detached for both arbitrary GDS files and Harden step quick-open', async () => {
    const root = await makeTempDir('ecos-klayout-open-')
    const bin = join(root, 'klayout')
    await writeFile(bin, '#!/bin/sh\nexit 0\n')
    await chmod(bin, 0o755)
    const arbitraryGds = join(root, 'chip.gds')
    await writeFile(arbitraryGds, 'gds-data')
    await mkdir(join(root, 'harden_ecc', 'output'), { recursive: true })
    const hardenGds = join(root, 'harden_ecc', 'output', 'gcd_harden.gds')
    await writeFile(hardenGds, 'harden-gds')

    const spawned: Array<{
      exe: string
      args: string[]
      unref: ReturnType<typeof vi.fn<() => void>>
    }> = []
    const spawnProcess = (exe: string, args: string[]) => {
      const proc = new EventEmitter() as EventEmitter & {
        unref: ReturnType<typeof vi.fn<() => void>>
      }
      proc.unref = vi.fn<() => void>()
      spawned.push({ exe, args, unref: proc.unref })
      queueMicrotask(() => proc.emit('spawn'))
      return proc
    }

    const res1 = await openGdsInKlayout({ gdsPath: arbitraryGds }, undefined, {
      env: { KLAYOUT_BIN: bin, DISPLAY: ':0' },
      platform: 'linux',
      spawnProcess,
    })
    expect(res1.executable).toBe(bin)
    expect(res1.gdsPath).toMatch(/chip\.gds$/)
    expect(spawned[0]?.unref).toHaveBeenCalledOnce()

    const res2 = await openGdsInKlayout(
      { workspacePath: root, step: 'harden' },
      async (p) => p,
      {
        env: { KLAYOUT_BIN: bin, DISPLAY: ':0' },
        platform: 'linux',
        spawnProcess,
      },
    )
    expect(res2.gdsPath).toMatch(/gcd_harden\.gds$/)
    expect(spawned[1]?.unref).toHaveBeenCalledOnce()

    await expect(
      openGdsInKlayout({ gdsPath: arbitraryGds }, undefined, {
        env: { KLAYOUT_BIN: bin },
        platform: 'linux',
        spawnProcess,
      }),
    ).rejects.toThrow('No Linux display environment detected')

    await expect(
      openGdsInKlayout({ gdsPath: join(root, 'bad.txt') }, undefined, {
        env: { KLAYOUT_BIN: bin, DISPLAY: ':0' },
        platform: 'linux',
        spawnProcess,
      }),
    ).rejects.toThrow('not a supported GDS/OASIS layout')
  })
})
