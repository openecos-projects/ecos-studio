import {
  EXPECTED_ECC_BUNDLE_VERSION as currentVersion,
  type EcosupUpdateInfo,
} from '@ecos-studio/shared'
import { EcosupCancelledError, type EcosupClient } from './ecosupClient'
import {
  readVerifiedSnapshotIdentity,
  assertStudioCompatibility,
} from './ecosupDiscovery'

function parseVersion(version: string) {
  const match =
    /^(\d+)\.(\d+)\.(\d+)(?:-([a-zA-Z0-9.-]+))?(?:\+[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/.exec(
      version,
    )
  if (!match) throw new Error('Invalid snapshot release tag')
  const core = match.slice(1, 4)
  const prerelease = match[4]?.split('.') ?? []
  if ([...core, ...prerelease].some((part) => !part || /^0\d+$/.test(part)))
    throw new Error('Invalid snapshot release tag')
  return { core, prerelease }
}

// SemVer ignores build metadata and orders numeric identifiers before text.
export function compareReleaseVersions(left: string, right: string) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  for (const key of ['core', 'prerelease'] as const) {
    const x = a[key],
      y = b[key]
    if (!x.length || !y.length) return Number(!x.length) - Number(!y.length)
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      if (x[i] === y[i]) continue
      const numericX = /^\d+$/.test(x[i]),
        numericY = /^\d+$/.test(y[i])
      if (numericX !== numericY) return numericX ? -1 : 1
      if (numericX && x[i].length !== y[i].length)
        return x[i].length < y[i].length ? -1 : 1
      return x[i] < y[i] ? -1 : 1
    }
    if (x.length !== y.length) return x.length < y.length ? -1 : 1
  }
  return 0
}

export async function checkChannel(
  client: EcosupClient,
  data: string,
  mirror: string,
  signal: AbortSignal,
  currentDigest?: string,
): Promise<EcosupUpdateInfo> {
  const base = { currentVersion, checkedAt: new Date().toISOString() }
  try {
    let digest: string | undefined
    await client.run(
      ['--mirror', mirror, 'resolve', '--profile', 'studio', '--channel', 'alpha'],
      (event) => {
        if (event.event === 'plan') digest = event.snapshot_digest
      },
      signal,
    )
    if (!digest) throw new Error('Missing channel snapshot')
    const payload = await readVerifiedSnapshotIdentity(client, data, digest, signal)
    const latestTag = payload.release_tag
    if (typeof latestTag !== 'string' || !latestTag.startsWith('v'))
      throw new Error('Invalid snapshot release tag')
    const latest = {
      ...base,
      latestTag,
      latestSnapshotDigest: digest,
      latestVersion: latestTag.slice(1),
    }
    const order = compareReleaseVersions(latest.latestVersion, currentVersion)
    if (order < 0)
      return {
        ...latest,
        status: 'channel_older',
        detail: `The channel currently serves ${latestTag}, an older release than this Studio build (v${currentVersion}).`,
      }
    if (order > 0)
      return {
        ...latest,
        status: 'incompatible_available',
        detail:
          'A newer toolchain release is available. Update ECOS Studio to use it. Your existing PDK will be reused.',
      }
    if (latest.latestVersion !== currentVersion)
      return {
        ...latest,
        status: 'error',
        detail: 'The channel serves a different build of the same release.',
      }
    if (currentDigest && currentDigest !== digest)
      return {
        ...latest,
        status: 'error',
        detail:
          'Snapshot consistency error: the same release tag has a different digest.',
      }
    assertStudioCompatibility(payload)
    return { ...latest, status: 'up_to_date' }
  } catch (error) {
    if (error instanceof EcosupCancelledError) throw error
    return {
      ...base,
      status: 'error',
      detail: error instanceof Error ? error.message : String(error),
    }
  }
}
