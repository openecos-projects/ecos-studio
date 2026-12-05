import { describe, expect, it } from 'vitest'
import type { ProjectManifest } from '@ecos-studio/shared'
import {
  readPhysicalConstraints,
  validatePhysicalConstraints,
  type PhysicalConstraintDraft,
} from './physicalConstraints'

function manifest(
  baseDesign: ProjectManifest['base_design'],
  patch: Record<string, unknown>,
): ProjectManifest {
  return {
    ...({} as ProjectManifest),
    base_design: baseDesign,
    workspaces: [
      {
        ...({} as ProjectManifest['workspaces'][number]),
        workspace_id: 'base',
        parameter_patch: patch,
      },
    ],
  }
}

describe('readPhysicalConstraints', () => {
  it('uses inherited settings and workspace overrides including scoped placement density', () => {
    const design = manifest(
      {
        parameters: {
          'floorplan.core_util': 0.6,
          'floorplan.aspect_ratio': '1.5',
          'place.target_density': 0.6,
          'cts.skew_bound': 0.08,
          frequency_max: 100,
          unrelated: 10,
        },
      },
      {
        'floorplan.core_util': 0.65,
        'placement:place.target_density': 0.7,
        'cts.max_buf_tran': '0.2',
        'design.frequency_mhz': 125,
      },
    )
    expect(readPhysicalConstraints(design, 'base')).toEqual({
      hasSdc: false,
      values: {
        'floorplan.core_util': 0.65,
        'floorplan.aspect_ratio': 1.5,
        'place.target_density': 0.7,
        'cts.skew_bound': 0.08,
        'cts.max_buf_tran': 0.2,
        'design.frequency_mhz': 125,
      },
    })
    expect(readPhysicalConstraints(design, 'missing').values).toEqual({
      'floorplan.core_util': 0.6,
      'floorplan.aspect_ratio': 1.5,
      'place.target_density': 0.6,
      'cts.skew_bound': 0.08,
      'design.frequency_mhz': 100,
    })
  })

  it('leaves missing and nonnumeric settings unset', () => {
    expect(readPhysicalConstraints(undefined, '')).toEqual({ hasSdc: false, values: {} })
    expect(
      readPhysicalConstraints(
        manifest(
          {
            sdc: ' ',
            parameters: { 'floorplan.core_util': true, 'place.target_density': '' },
          },
          {},
        ),
        'base',
      ),
    ).toEqual({ hasSdc: false, values: {} })
  })
})

describe('validatePhysicalConstraints', () => {
  const empty = readPhysicalConstraints(undefined, '')

  it.each([
    [
      {
        'floorplan.core_util': '0.05',
        'floorplan.aspect_ratio': '0.2',
        'place.target_density': '0.1',
      },
      [0.05, 0.2, 0.1],
    ],
    [
      {
        'floorplan.core_util': '0.95',
        'floorplan.aspect_ratio': '5.0',
        'place.target_density': '1.0',
      },
      [0.95, 5, 1],
    ],
  ] as const)('accepts inclusive range limits', (draft, values) => {
    const result = validatePhysicalConstraints(empty, draft)
    expect(result.valid).toBe(true)
    expect(Object.values(result.patch)).toEqual(values)
  })

  it.each([
    ['floorplan.core_util', '0.049', 'constraintRange'],
    ['floorplan.core_util', '0.96', 'constraintRange'],
    ['floorplan.aspect_ratio', '0.19', 'constraintRange'],
    ['floorplan.aspect_ratio', '5.01', 'constraintRange'],
    ['place.target_density', '0.09', 'constraintRange'],
    ['place.target_density', '1.01', 'constraintRange'],
    ['cts.skew_bound', '-0.1', 'constraintNonnegative'],
    ['cts.max_buf_tran', '-0.1', 'constraintNonnegative'],
    ['design.frequency_mhz', '0', 'constraintPositive'],
    ['design.frequency_mhz', 'Infinity', 'constraintNumber'],
    ['design.frequency_mhz', '1e900', 'constraintNumber'],
    ['design.frequency_mhz', '0xff', 'constraintNumber'],
    ['design.frequency_mhz', '150MHz', 'constraintNumber'],
  ] as const)('rejects %s=%s and withholds the entire patch', (key, value, error) => {
    expect(
      validatePhysicalConstraints(empty, { 'cts.skew_bound': '0.08', [key]: value }),
    ).toMatchObject({
      valid: false,
      errors: { [key]: { key: error } },
      patch: {},
    })
  })

  it('emits only numeric changes and leaves the inputs intact', () => {
    const current = Object.freeze({
      hasSdc: false,
      values: Object.freeze({ 'floorplan.core_util': 0.6, 'place.target_density': 0.7 }),
    })
    const draft: PhysicalConstraintDraft = Object.freeze({
      'floorplan.core_util': '0.600',
      'floorplan.aspect_ratio': '',
      'place.target_density': ' .75 ',
      'cts.skew_bound': '8e-2',
      'cts.max_buf_tran': '0',
      'design.frequency_mhz': '150',
    })
    expect(validatePhysicalConstraints(current, draft)).toEqual({
      valid: true,
      errors: {},
      patch: {
        'place.target_density': 0.75,
        'cts.skew_bound': 0.08,
        'cts.max_buf_tran': 0,
        'design.frequency_mhz': 150,
      },
    })
  })

  it('prevents clearing an existing value and preserves unchanged legacy values', () => {
    const current = { hasSdc: false, values: { 'floorplan.core_util': 1 } }
    expect(
      validatePhysicalConstraints(current, { 'floorplan.core_util': '' }).errors,
    ).toEqual({
      'floorplan.core_util': { key: 'constraintNumber' },
    })
    expect(
      validatePhysicalConstraints(current, {
        'floorplan.core_util': '1.0',
        'floorplan.aspect_ratio': '1',
      }).patch,
    ).toEqual({ 'floorplan.aspect_ratio': 1 })
  })

  it('omits frequency from the patch when an SDC owns timing', () => {
    const current = readPhysicalConstraints(
      manifest({ sdc: 'constraints/design.sdc' }, {}),
      'base',
    )
    expect(current.hasSdc).toBe(true)
    expect(
      validatePhysicalConstraints(current, {
        'design.frequency_mhz': '150',
        'floorplan.core_util': '0.65',
      }).patch,
    ).toEqual({ 'floorplan.core_util': 0.65 })
  })
})
