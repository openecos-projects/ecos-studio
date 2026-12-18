import { beforeEach, describe, expect, it } from 'vitest'

import {
  consumePendingHomeRunArtifactReset,
  isHomeRunArtifactResetPending,
  requestHomeRunArtifactReset,
} from './homeRunArtifacts'

describe('homeRunArtifacts', () => {
  beforeEach(() => {
    consumePendingHomeRunArtifactReset('/workspace/a_rerun_place')
  })

  it('tracks and consumes pending reset requests for open-time cache clear', () => {
    expect(isHomeRunArtifactResetPending('/workspace/a_rerun_place')).toBe(false)
    requestHomeRunArtifactReset('/workspace/a_rerun_place/')
    expect(isHomeRunArtifactResetPending('/workspace/a_rerun_place')).toBe(true)
    expect(consumePendingHomeRunArtifactReset('/workspace/a_rerun_place')).toBe(true)
    expect(isHomeRunArtifactResetPending('/workspace/a_rerun_place')).toBe(false)
    expect(consumePendingHomeRunArtifactReset('/workspace/a_rerun_place')).toBe(false)
  })
})
