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

function compareDecimal(left: string, right: string) {
  const a = left.replace(/^0+(?=\d)/, '')
  const b = right.replace(/^0+(?=\d)/, '')
  if (a.length !== b.length) return a.length < b.length ? -1 : 1
  return a === b ? 0 : a < b ? -1 : 1
}

// Total order on non-numeric prerelease identifiers that matches ASCII everywhere
// except ordering the contiguous `post<digits>*` band by numeric post count first.
function compareNonNumericIdentifier(left: string, right: string) {
  const postLeft = /^post(\d+)(.*)$/.exec(left)
  const postRight = /^post(\d+)(.*)$/.exec(right)
  const bucketLeft = postLeft ? 1 : left < 'post0' ? 0 : 2
  const bucketRight = postRight ? 1 : right < 'post0' ? 0 : 2
  if (bucketLeft !== bucketRight) return bucketLeft < bucketRight ? -1 : 1
  if (postLeft && postRight) {
    const numberOrder = compareDecimal(postLeft[1], postRight[1])
    if (numberOrder !== 0) return numberOrder
    if (postLeft[2] !== postRight[2]) return postLeft[2] < postRight[2] ? -1 : 1
  }
  return left === right ? 0 : left < right ? -1 : 1
}

// SemVer ignores build metadata and orders numeric identifiers before text.
// Within text identifiers, PEP 440 post-releases (`post1`, `post2`, `post10`)
// use a strictly transitive numeric order.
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
      if (numericX) return compareDecimal(x[i], y[i])
      return compareNonNumericIdentifier(x[i], y[i])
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
