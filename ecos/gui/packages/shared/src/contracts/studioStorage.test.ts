import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  desktopApiIpcChannels,
  type DesktopApi,
  type StudioStorageApi,
  type StudioStorageSnapshot,
} from '../index.ts'

describe('Studio storage contract', () => {
  it('publishes a read-only storage API and dedicated IPC channels', () => {
    expectTypeOf<
      NonNullable<DesktopApi['studioStorage']>
    >().toEqualTypeOf<StudioStorageApi>()
    expectTypeOf<StudioStorageApi['inspect']>().toEqualTypeOf<
      (paths: readonly string[]) => Promise<StudioStorageSnapshot>
    >()
    expect(desktopApiIpcChannels.studioStorageInspect).toBe('studio-storage:inspect')
    expect(desktopApiIpcChannels.studioStorageOpenInFolder).toBe(
      'studio-storage:open-in-folder',
    )
  })
})
