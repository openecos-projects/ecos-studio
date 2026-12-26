import { describe, expect, it } from 'vitest'
import { artifactDescriptor } from './backendWorkspaceDetail'

describe('artifactDescriptor', () => {
  it('forwards the ECC materialization capability without exposing the marker path', () => {
    const descriptor = artifactDescriptor({
      artifactId: 'layout-drc',
      availability: 'available',
      kind: 'layout_geometry',
      name: 'headless.json',
      reference: 'drc_ecc/output/geometry/headless.json',
      stepId: 'drc',
      materializable: true,
    })
    expect(descriptor.materializable).toBe(true)
    expect(descriptor).not.toHaveProperty('reference')
  })

  it('exposes a timing corner without exposing the workspace-relative path', () => {
    const descriptor = artifactDescriptor({
      artifactId: 'timing-paths-sta',
      availability: 'available',
      kind: 'timing_paths',
      name: 'MAX_125/RCworst/timing_paths.json',
      reference: 'sta_ecc/feature/MAX_125/RCworst/timing_paths.json',
      stepId: 'sta',
    })

    expect(descriptor).toEqual({
      artifactId: 'timing-paths-sta',
      availability: 'available',
      kind: 'timing_paths',
      name: 'MAX_125/RCworst/timing_paths.json',
      stepId: 'sta',
      timingCorner: 'MAX_125/RCworst',
    })
    expect(descriptor).not.toHaveProperty('reference')
  })
})
