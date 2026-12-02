interface SizedAsset {
  size: number | null
}

interface PdkDownloadAsset extends SizedAsset {
  packages: readonly SizedAsset[]
  supplemental_assets: readonly SizedAsset[]
  hasDynamicPostInstallDownloads?: boolean
}

export function pdkDownloadSize(asset: PdkDownloadAsset | null): {
  size: number | null
  size_partial: boolean
} {
  if (!asset) return { size: null, size_partial: false }
  let bytes = 0
  let unknown = asset.hasDynamicPostInstallDownloads === true
  for (const { size } of [asset, ...asset.packages, ...asset.supplemental_assets]) {
    if (size === null || !Number.isFinite(size) || size <= 0) unknown = true
    else bytes += size
  }
  return { size: bytes || null, size_partial: bytes > 0 && unknown }
}

export function pdkVersionSizes(
  versions: readonly { version: string; asset: PdkDownloadAsset | null }[],
) {
  const sizes = versions.map(({ version, asset }) => ({
    version,
    ...pdkDownloadSize(asset),
  }))
  return {
    available_version_sizes: Object.fromEntries(
      sizes.map(({ version, size }) => [version, size]),
    ),
    partial_size_versions: sizes
      .filter(({ size_partial }) => size_partial)
      .map(({ version }) => version),
  }
}
