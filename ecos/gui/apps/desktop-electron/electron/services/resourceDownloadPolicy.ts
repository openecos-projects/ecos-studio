import type { ResourceMirrorMode } from '@ecos-studio/shared'

interface MirroredAsset {
  cnb_url?: string | null
}

export function hasDownloadMirror(
  asset:
    | (MirroredAsset & {
        packages?: readonly MirroredAsset[]
        supplemental_assets?: readonly MirroredAsset[]
      })
    | null,
): boolean {
  return Boolean(
    asset &&
    [asset, ...(asset.packages ?? []), ...(asset.supplemental_assets ?? [])].some(
      (part) => part.cnb_url?.trim(),
    ),
  )
}

export function orderDownloadSources(
  primary: string,
  mirrorUrl: string | null | undefined,
  mode: ResourceMirrorMode,
  prefersMirror: boolean,
) {
  const mirror = mode === 'github' ? null : mirrorUrl?.trim() || null
  const mirrorFirst = mirror && (mode === 'cnb' || (prefersMirror && mode === 'auto'))
  return {
    first: mirrorFirst ? mirror : primary,
    second: mirrorFirst ? primary : mirror,
    mirror,
  }
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException || error instanceof Error) &&
    error.name === 'AbortError'
  )
}

export function canFailOver(
  fallback: string | null,
  error: unknown,
  signal?: AbortSignal,
): fallback is string {
  return Boolean(fallback) && !isAbortError(error) && !signal?.aborted
}
