import { beforeEach, describe, expect, it } from 'vitest'

import {
  consumePendingHomeRunArtifactReset,
  requestHomeRunArtifactReset,
} from './homeRunArtifacts'

describe('homeRunArtifacts pending reset', () => {
  beforeEach(() => {
    consumePendingHomeRunArtifactReset('/workspace/a_rerun_place')
  })

  it('still accepts pending reset requests for open-time cache clear', () => {
    requestHomeRunArtifactReset('/workspace/a_rerun_place')
    expect(consumePendingHomeRunArtifactReset('/workspace/a_rerun_place')).toBe(true)
  })
})
