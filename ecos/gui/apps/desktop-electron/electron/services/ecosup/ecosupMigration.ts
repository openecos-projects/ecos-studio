import { readProfileReceipt } from './ecosupProfile'
import { isAbsolute, normalize } from 'node:path'
import {
  EXPECTED_ECC_BUNDLE_VERSION,
  type EcosupMigrationHint,
  type EcosupDiscoveryStatus,
} from '@ecos-studio/shared'
import { tierName } from './ecosupDiscovery'
import { temporaryMount } from './paths'

const versionPattern = /^v?([0-9][a-zA-Z0-9.+_-]{0,127})$/

// Only preference hints leave this boundary. In particular the external root
// is display metadata and must never be supplied as an installation argument.
export async function inspectIncompatibleStudioProfile(
  stateDir: string,
): Promise<EcosupMigrationHint | undefined> {
  const record = await readProfileReceipt(stateDir, 'studio', true)
  const profile = record?.profile
  if (
    typeof profile !== 'string' ||
    !profile.startsWith('studio-') ||
    profile === 'studio-' + EXPECTED_ECC_BUNDLE_VERSION
  )
    return
  const previousVersion = versionPattern.exec(profile.slice(7))?.[1]
  if (!previousVersion) return
  const ownership =
    record.ownership === 'imported' || record.ownership === 'shared-readonly'
      ? record.ownership
      : 'managed'
  const root = record.pdk_root
  return {
    previousProfile: profile,
    previousVersion,
    ownership,
    tier: tierName(record.pdk_profile),
    ccs: Array.isArray(record.ccs)
      ? record.ccs.filter(
          (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9_-]+$/.test(v),
        )
      : [],
    withAgent: record.with_agent === true || !!record.trees?.['ecos-agent'],
    withCpuSim:
      record.with_cpu_sim === true ||
      !!record.trees?.['riscv-toolchain'] ||
      !!record.trees?.['ecc-fe-cpu-rtl'],
    eccOnly: record.ecc_only === true,
    ...(ownership !== 'managed' &&
    typeof root === 'string' &&
    isAbsolute(root) &&
    normalize(root) === root &&
    !root.includes('\0') &&
    !/[\r\n]/.test(root) &&
    !temporaryMount(root)
      ? { externalPdkRoot: root }
      : {}),
  }
}

export async function inspectIncompatibleCliProfile(
  stateDir: string,
): Promise<EcosupDiscoveryStatus | undefined> {
  const record = await readProfileReceipt(stateDir, 'cli')
  const cliVersion =
    typeof record?.release_tag === 'string' &&
    versionPattern.exec(record.release_tag)?.[1]
  if (cliVersion && cliVersion !== EXPECTED_ECC_BUNDLE_VERSION)
    return {
      kind: 'cli_incompatible',
      cliVersion,
      detail:
        'CLI ' +
        cliVersion +
        ' is incompatible with this Studio. Install the pinned Studio profile separately.',
    }
}
