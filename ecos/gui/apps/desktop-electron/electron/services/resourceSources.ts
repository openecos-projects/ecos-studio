import { rm } from 'node:fs/promises'
import type { ResourceMirrorMode } from '@ecos-studio/shared'
import type { MirrorFallbackPreference } from './mirrorFallbackPreference'
import { canFailOver, orderDownloadSources, isAbortError } from './resourceDownloadPolicy'

export interface ArchiveSource {
  url: string
  size: number | null
  sha256: string
  strip_prefix?: string | null
}
export interface MirrorMetadata {
  cnb_url?: string | null
  cnb_sha256?: string | null
  cnb_size?: number | null
  cnb_strip_prefix?: string | null
  mirrors?: ArchiveSource[]
}

export function parseMirrors(record: Record<string, unknown>): MirrorMetadata {
  const mirrors: ArchiveSource[] = []
  if (Array.isArray(record.mirrors))
    for (const item of record.mirrors) {
      if (typeof item?.url !== 'string' || !item.url.trim()) continue
      mirrors.push({
        url: item.url.trim(),
        sha256: item.sha256 ?? record.sha256,
        size: item.size ?? record.size ?? null,
        strip_prefix:
          item.strip_prefix === undefined ? record.strip_prefix : item.strip_prefix,
      })
    }
  return {
    mirrors,
    cnb_sha256:
      typeof record.cnb_sha256 === 'string'
        ? record.cnb_sha256.trim().toLowerCase()
        : null,
    cnb_size: typeof record.cnb_size === 'number' ? record.cnb_size : null,
    cnb_strip_prefix:
      record.cnb_strip_prefix === null
        ? null
        : typeof record.cnb_strip_prefix === 'string'
          ? record.cnb_strip_prefix
          : undefined,
  }
}

export async function downloadVerifiedSource(
  asset: ArchiveSource & MirrorMetadata,
  destination: string,
  download: (source: ArchiveSource) => Promise<void>,
  verify: (file: string, digest: string, signal?: AbortSignal) => Promise<boolean>,
  label: string,
  preference: MirrorFallbackPreference,
  mode: ResourceMirrorMode,
  signal: AbortSignal | undefined,
  onSwitch?: (url: string) => void,
): Promise<ArchiveSource> {
  const { url, cnb_url, mirrors = [] } = asset
  const { first, second, mirror } = orderDownloadSources(
    url,
    cnb_url,
    mode,
    preference.prefersMirror(url),
  )
  const sources = new Map<string, ArchiveSource>([[url, asset]])
  if (mirror)
    sources.set(mirror, {
      url: mirror,
      sha256: asset.cnb_sha256 ?? asset.sha256,
      size: asset.cnb_size ?? asset.size,
      strip_prefix:
        asset.cnb_strip_prefix === undefined
          ? asset.strip_prefix
          : asset.cnb_strip_prefix,
    })
  for (const source of mirrors) if (source.url !== url) sources.set(source.url, source)
  const urls = [
    ...new Set([
      first,
      ...(second ? [second] : []),
      ...(mode === 'github' ? [] : mirrors.map((item) => item.url)),
    ]),
  ]
  const failures: string[] = []
  for (const [i, key] of urls.entries()) {
    const source = sources.get(key)!
    if (i) {
      await rm(destination, { force: true })
      onSwitch?.(key)
    }
    try {
      signal?.throwIfAborted()
      if (
        source !== asset &&
        (!/^[a-f\d]{64}$/i.test(source.sha256) ||
          (source.size != null &&
            (!Number.isSafeInteger(source.size) || source.size <= 0)) ||
          (source.strip_prefix != null && typeof source.strip_prefix !== 'string'))
      )
        throw new Error('Invalid mirror metadata for ' + key)
      await download(source)
      if (!(await verify(destination, source.sha256, signal))) {
        await rm(destination, { force: true })
        throw new Error('SHA256 verification failed for ' + label)
      }
      signal?.throwIfAborted()
      if (mode === 'auto') {
        if (key === mirror) preference.recordFailover(url)
        else preference.clearFailover(url)
      }
      return source
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) throw error
      failures.push(error instanceof Error ? error.message : String(error))
      if (!canFailOver(urls[i + 1] ?? null, error, signal)) {
        if (!i) throw error
        throw new Error(failures.join('\n'), { cause: error })
      }
    }
  }
  throw new Error('No download sources')
}

// A legacy git archive may differ from the primary archive. Retain its
// actual digest in the receipt and accept it for this version's drift checks.
export function sourceDigests(asset: ArchiveSource & MirrorMetadata) {
  return [
    asset.sha256,
    asset.cnb_url ? asset.cnb_sha256 : null,
    ...(asset.mirrors ?? []).map((m) => m.sha256),
  ]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .map((value) => value.toLowerCase())
}
