import {
  EXPECTED_ECC_BUNDLE_VERSION as currentVersion,
  type EcosupUpdateInfo,
} from '@ecos-studio/shared'
import { EcosupCancelledError, type EcosupClient } from './ecosupClient'
import {
  readVerifiedSnapshotIdentity,
  assertStudioCompatibility,
} from './ecosupDiscovery'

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
    if (typeof latestTag !== 'string' || !/^v[0-9][\w.+-]*$/.test(latestTag))
      throw new Error('Invalid snapshot release tag')
    const latest = {
      ...base,
      latestTag,
      latestSnapshotDigest: digest,
      latestVersion: latestTag.slice(1),
    }
    if (latestTag !== 'v' + currentVersion)
      return {
        ...latest,
        status: 'incompatible_available',
        detail:
          'A newer toolchain release is available. Update ECOS Studio to use it. Your existing PDK will be reused.',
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
