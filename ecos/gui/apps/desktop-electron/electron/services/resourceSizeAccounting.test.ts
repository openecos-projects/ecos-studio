import { describe, expect, it } from 'vitest'
import { pdkDownloadSize, pdkVersionSizes } from './resourceSizeAccounting'

describe('PDK download sizes', () => {
  const supplementalBytes = 30 * 1024 ** 2

  it('adds the base archive and every required part when all sizes are known', () => {
    expect(
      pdkDownloadSize({
        size: 20,
        packages: [{ size: 10 }],
        supplemental_assets: [{ size: supplementalBytes }],
      }),
    ).toEqual({ size: supplementalBytes + 30, size_partial: false })
  })

  it('preserves known supplemental bytes as a lower bound when the archive size is unknown', () => {
    expect(
      pdkDownloadSize({
        size: null,
        packages: [],
        supplemental_assets: [{ size: supplementalBytes }],
      }),
    ).toEqual({ size: supplementalBytes, size_partial: true })
  })

  it('reports known archive bytes as a lower bound when post-install downloads are discovered later', () => {
    expect(
      pdkDownloadSize({
        size: 20,
        packages: [],
        supplemental_assets: [],
        hasDynamicPostInstallDownloads: true,
      }),
    ).toEqual({ size: 20, size_partial: true })
  })

  it('marks the total partial when a package or supplemental asset has unknown size', () => {
    for (const size of [null, 0, NaN]) {
      expect(
        pdkDownloadSize({
          size: 20,
          packages: [{ size }],
          supplemental_assets: [],
        }),
      ).toEqual({ size: 20, size_partial: true })
      expect(
        pdkDownloadSize({
          size: 20,
          packages: [],
          supplemental_assets: [{ size }],
        }),
      ).toEqual({ size: 20, size_partial: true })
    }
  })

  it('reports independent sizes and partial flags for each version', () => {
    expect(
      pdkVersionSizes([
        {
          version: '2.0',
          asset: {
            size: null,
            packages: [],
            supplemental_assets: [{ size: supplementalBytes }],
          },
        },
        { version: '1.0', asset: { size: 10, packages: [], supplemental_assets: [] } },
        { version: '0.5', asset: null },
      ]),
    ).toEqual({
      available_version_sizes: { '2.0': supplementalBytes, '1.0': 10, '0.5': null },
      partial_size_versions: ['2.0'],
    })
  })

  it('returns unknown when no required part has a known size', () => {
    expect(
      pdkDownloadSize({
        size: null,
        packages: [{ size: null }],
        supplemental_assets: [],
      }),
    ).toEqual({ size: null, size_partial: false })
    expect(pdkDownloadSize(null)).toEqual({ size: null, size_partial: false })
  })
})
