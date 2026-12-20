import { mkdir, mkdtemp, rm, writeFile, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { it, expect, vi } from 'vitest'
import { createCachedPdkVerifier, verifyIcs55PdkRoot } from './verifyPdkRoot'

it('coalesces verification, invalidates by installation, CLI, stat and TTL, and retries failures', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pdk-cache-'))
  const root = join(dir, 'pdk')
  try {
    await mkdir(root)
    let command = join(dir, 'ecc-a')
    await writeFile(command, '')
    const verify = vi.fn(async () => ({
      techLef: 'tech',
      cellLefs: ['cell'],
      liberty: ['lib'],
    }))
    const cached = createCachedPdkVerifier(() => command, verify)
    const [first, second] = await Promise.all([cached(root), cached(root)])
    expect(first).toEqual(second)
    expect(first.cellLefs).not.toBe(second.cellLefs)
    expect(verify).toHaveBeenCalledTimes(1)
    await cached(root, true)
    await utimes(root, 1, 1)
    await cached(root)
    command = join(dir, 'ecc-b')
    await writeFile(command, '')
    await cached(root)
    expect(verify).toHaveBeenCalledTimes(4)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
    verify.mockRejectedValueOnce(new Error('invalid PDK'))
    await expect(cached(root)).rejects.toThrow('invalid PDK')
    await cached(root)
    expect(verify).toHaveBeenCalledTimes(6)
  } finally {
    vi.restoreAllMocks()
    await rm(dir, { recursive: true, force: true })
  }
})

it.each(['verify', 'legacy record', 'unsupported option'])(
  'resolves PDK resources via %s',
  async (mode) => {
    const paths = {
      tech_lef_path: '/p/tech',
      lef_paths: ['/p/cell'],
      lib_paths: ['/p/lib'],
    }
    const run = vi.fn(async (args: readonly string[], options?: { cwd?: string }) => {
      if (args[0] === 'pdk') {
        expect(args).toEqual([
          'pdk',
          'verify',
          '--root',
          '/p',
          '--pdk',
          'ics55',
          '--json',
        ])
        if (mode === 'unsupported option') throw new Error('unknown option --root')
        return {
          stdout: JSON.stringify([
            { pdk: 'verify', status: 'pass', ...(mode === 'verify' ? paths : {}) },
          ]),
        }
      }
      const config = join(options!.cwd!, 'preview', 'config')
      await mkdir(config, { recursive: true })
      await writeFile(
        join(config, 'db_ecc.json'),
        JSON.stringify({ INPUT: { ...paths, lib_path: paths.lib_paths } }),
      )
      return { stdout: '' }
    })
    expect(
      await verifyIcs55PdkRoot(
        { run } as unknown as import('./cliProcess').EccCliProcess,
        '/p',
      ),
    ).toEqual({ techLef: '/p/tech', cellLefs: ['/p/cell'], liberty: ['/p/lib'] })
    expect(run).toHaveBeenCalledTimes(mode === 'verify' ? 1 : 2)
  },
)

it('invalidates nested imported inputs, managed state and verifier in-place upgrades', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pdk-signature-'))
  try {
    const root = join(dir, 'pdk')
    await mkdir(join(root, 'IP'), { recursive: true })
    const command = join(dir, 'ecc')
    const paths = [
      command,
      join(root, 'VERSION'),
      join(root, 'IP/tech.lef'),
      join(root, 'IP/cell.lib'),
    ]
    for (const file of paths) await writeFile(file, 'v1')
    const verify = vi.fn(async () => ({
      techLef: paths[2],
      cellLefs: [],
      liberty: [paths[3]],
    }))
    const cached = createCachedPdkVerifier(() => command, verify)
    await cached(root)
    for (const file of paths) {
      await writeFile(file, 'version-2')
      await cached(root)
    }
    expect(verify).toHaveBeenCalledTimes(5)
    const meta = join(root, '.ecos-view.json')
    for (const view_sha256 of ['a', 'b']) {
      await writeFile(meta, JSON.stringify({ view_sha256: view_sha256.repeat(64) }))
      await cached(root)
    }
    expect(verify).toHaveBeenCalledTimes(7)
    await writeFile(meta, '{"complete":false}')
    await expect(cached(root)).rejects.toThrow('Incomplete')
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
})

it('passes the exact managed lite profile to ECC instead of assuming standard', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pdk-lite-'))
  try {
    await writeFile(join(root, '.ecos-view.json'), '{"pdk_profile":"ics55-9t-lite"}')
    const run = vi.fn(async () => ({
      stdout: JSON.stringify([
        {
          pdk: 'verify',
          status: 'pass',
          tech_lef_path: '/t',
          lef_paths: ['/c'],
          lib_paths: ['/l'],
        },
      ]),
    }))
    await verifyIcs55PdkRoot(
      { run } as unknown as import('./cliProcess').EccCliProcess,
      root,
    )
    expect(run).toHaveBeenCalledWith(
      expect.arrayContaining(['--profile', 'lite']),
      expect.anything(),
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
