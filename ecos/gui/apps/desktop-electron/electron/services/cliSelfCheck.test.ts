import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EXPECTED_ECC_COMMIT } from '@ecos-studio/shared'
import {
  cacheEccExecutableCheck,
  checkCompatibility,
  parseEccVersionContract,
  parseVersionFromSelfCheckDetail,
  pdkFailureSummary,
  selfCheckPdkRoot,
  runSelfCheck,
} from './cliSelfCheck'

it('shares ECC file checks only for an unchanged file and pin, and retries failures', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ecos-cli-probe-'))
  try {
    const file = join(dir, 'ecc')
    await writeFile(file, 'first')
    const check = vi.fn(async () => 'digest')
    const cached = cacheEccExecutableCheck(check)
    await Promise.all([cached(file), cached(file)])
    await cached(file)
    expect(check).toHaveBeenCalledOnce()
    await cached(file, 'managed')
    expect(check).toHaveBeenCalledTimes(2)
    await writeFile(file, 'second')
    check.mockRejectedValueOnce(new Error('not ready'))
    await expect(cached(file, 'managed')).rejects.toThrow('not ready')
    await expect(cached(file, 'managed')).resolves.toBe('digest')
    expect(check).toHaveBeenCalledTimes(4)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('parseVersionFromSelfCheckDetail', () => {
  it('preserves PEP 440 prerelease and post-release versions', () => {
    expect(parseVersionFromSelfCheckDetail('ecc 0.1.0a12')).toBe('0.1.0a12')
    expect(parseVersionFromSelfCheckDetail('ecc 0.1.0rc1')).toBe('0.1.0rc1')
    expect(parseVersionFromSelfCheckDetail('ecc 0.2.0a2')).toBe('0.2.0a2')
    expect(parseVersionFromSelfCheckDetail('ecc 0.2.0a2.post1')).toBe('0.2.0a2.post1')
    expect(parseVersionFromSelfCheckDetail('ecc 0.2.0b1.post2')).toBe('0.2.0b1.post2')
    expect(parseVersionFromSelfCheckDetail('ecc 0.2.0rc1.post1')).toBe('0.2.0rc1.post1')
    expect(parseVersionFromSelfCheckDetail('ecc 0.2.0.post1')).toBe('0.2.0.post1')
    expect(parseVersionFromSelfCheckDetail('ecc, version 0.2.0a2.post1+g123')).toBe(
      '0.2.0a2.post1+g123',
    )
  })

  it('preserves semver final, prerelease, post-release, and build suffixes', () => {
    expect(parseVersionFromSelfCheckDetail('ecc 0.2.0')).toBe('0.2.0')
    expect(parseVersionFromSelfCheckDetail('ecc 0.1.0-alpha.12')).toBe('0.1.0-alpha.12')
    expect(parseVersionFromSelfCheckDetail('ecc 0.2.0-alpha.2.post1')).toBe(
      '0.2.0-alpha.2.post1',
    )
    expect(parseVersionFromSelfCheckDetail('ecc 0.2.0-alpha--test')).toBe(
      '0.2.0-alpha--test',
    )
    expect(parseVersionFromSelfCheckDetail('ecc 0.2.0-beta-')).toBe('0.2.0-beta-')
    expect(parseVersionFromSelfCheckDetail('ecc 1.0.0+build.7')).toBe('1.0.0+build.7')
  })

  it('never reads PDK release paths as ECC versions', () => {
    const detail =
      'pdk failed: [{"pdk":"show","path":"/pdks/v2-2026.10.28-525ac37"},{"kind":"error","reason":"Ambiguous PDK manifests: found checksums in both the root and sha256/"}]'
    expect(parseVersionFromSelfCheckDetail(detail)).toBeNull()
    expect(parseVersionFromSelfCheckDetail('/tools/ecc/1.2.3')).toBeNull()
    expect(pdkFailureSummary(detail)).toContain('Ambiguous PDK manifests')
    expect(pdkFailureSummary(detail)).not.toMatch(/2026|\[/)
    expect(pdkFailureSummary('pdk failed: [{')).toContain('Check the PDK root')
    expect(pdkFailureSummary('[{"error":"missing checksum"}]')).toContain(
      'missing checksum',
    )
    const timeoutSummary = pdkFailureSummary('verification timed out (600000 ms)')
    expect(timeoutSummary).toBe(
      'PDK verification failed: verification timed out (600000 ms). Check the PDK root and checksum manifest, then retry.',
    )
    expect(timeoutSummary).not.toMatch(/\p{Script=Han}/u)
  })

  it('returns null when no version is present or suffixes are malformed', () => {
    expect(parseVersionFromSelfCheckDetail(null)).toBeNull()
    expect(parseVersionFromSelfCheckDetail('loader error')).toBeNull()
    expect(parseVersionFromSelfCheckDetail('ecc 0.2.0a2.')).toBeNull()
    expect(parseVersionFromSelfCheckDetail('ecc 0.2.0a2..post1')).toBeNull()
    expect(parseVersionFromSelfCheckDetail('ecc 0.2.0a2.anything')).toBeNull()
    expect(parseVersionFromSelfCheckDetail('ecc 0.2.0a2.post1+build..7')).toBeNull()
    expect(parseVersionFromSelfCheckDetail('ecc 0.2.0a2.post1+build.')).toBeNull()
  })
})

describe('ADR-D7 compatibility', () => {
  const profiles = ['ics55-9t-lite', 'ics55-9t-standard', 'ics55-9t-full']
  const info = {
    schema_version: 2,
    version: '0.1.0a12',
    commit: EXPECTED_ECC_COMMIT,
    cli_protocol_version: 2,
    workspace_schema_version: 3,
    pdk_schema: 'ics55-v2',
    supported_pdk_profiles: profiles,
  }
  it('reports the exact PDK root, missing inputs and the separate verification budget', async () => {
    const spawn = vi.fn((_command: string, args: readonly string[]) => {
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
      })
      queueMicrotask(() => {
        const output =
          args[0] === 'version'
            ? JSON.stringify(info)
            : args[0] === 'pdk'
              ? '[{"missing_files":["io.lib"]}]'
              : 'ecc 0.1.0a12'
        child.stdout.emit('data', Buffer.from(output))
        child.emit('close', args[0] === 'pdk' ? 1 : 0)
      })
      return child
    })
    const result = await runSelfCheck(
      spawn,
      'ecc',
      {
        ECC_PDK_ROOT: '/actual/ics55',
        ECOS_PDK_VERIFY_TIMEOUT_MS: '150000',
      },
      5000,
    )
    expect(spawn).toHaveBeenLastCalledWith(
      'ecc',
      expect.arrayContaining(['pdk', 'verify']),
      expect.objectContaining({ timeout: 150_000 }),
    )
    expect(result).toMatchObject({
      ok: false,
      detail: expect.stringMatching(/actual.*missing files: io\.lib/),
    })
  })

  it('accepts all three 9T tiers with or without CCS and matches Python prereleases', () => {
    for (const supported_pdk_profiles of [profiles, [...profiles, 'ics55-9t-ccs']])
      expect(() =>
        checkCompatibility({ ...info, supported_pdk_profiles }, '0.1.0-alpha.12'),
      ).not.toThrow()
    expect(() =>
      checkCompatibility({ ...info, version: '0.2.0a2.post1' }, '0.2.0-alpha.2.post1'),
    ).not.toThrow()
    expect(() =>
      checkCompatibility({ ...info, version: '0.2.0a2.post1' }, '0.2.0-alpha.2'),
    ).toThrow('Incompatible')
    expect(() =>
      checkCompatibility({ ...info, version: '0.2.0a2' }, '0.2.0-alpha.2.post1'),
    ).toThrow('Incompatible')
    expect(() => checkCompatibility(info, '0.1.0-alpha.13')).toThrow('Incompatible')
  })
  it('rejects extra fields, incorrect schemas and invalid tier lists in both paths', () => {
    for (const change of [
      { commands: [] },
      { schema_version: 1 },
      { workspace_schema_version: 2 },
      { cli_protocol_version: 1 },
      { pdk_schema: 'unrecognized-pdk' },
      { supported_pdk_profiles: profiles.slice(1) },
      { supported_pdk_profiles: [...profiles, 'other'] },
    ]) {
      const value = { ...info, ...change }
      expect(parseEccVersionContract(JSON.stringify(value))).toBeNull()
      expect(() => checkCompatibility(value)).toThrow('Incompatible')
    }
  })
})

it('prefers registered ICS55 v2 over a stale shell path', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'selfcheck-'))
  try {
    const resources = join(dir, 'ecos-studio/resources')
    await mkdir(resources, { recursive: true })
    const env = { XDG_STATE_HOME: dir, CHIPCOMPILER_ICS55_PDK_ROOT: '/old' }
    expect(await selfCheckPdkRoot(env)).toBe('/old')
    await writeFile(
      join(resources, 'pdk-inventory.json'),
      JSON.stringify({
        schemaVersion: 1,
        installations: [{ familyId: 'ics55', ownership: 'managed', root: dir }],
      }),
    )
    await writeFile(join(dir, 'VERSION'), 'ics55-v2')
    expect(await selfCheckPdkRoot(env)).toBe(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
