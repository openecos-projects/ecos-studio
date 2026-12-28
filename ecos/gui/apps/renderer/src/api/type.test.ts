import { describe, expect, it } from 'vitest'
import {
  ECC_FLOW_STEPS,
  ECC_LEGACY_RETIRED_PERSISTED_STEPS,
  eccFlowStepKey,
  flowStepRegistry,
} from '@ecos-studio/shared'
import {
  FLOW_START_DISABLED_STEPS,
  StepEnum,
  catalogAppliesToFlowStep,
  formatStepToolName,
  getStepMetadata,
  isHistoricalStep,
  sameFlowStepName,
} from './type'

describe('sameFlowStepName', () => {
  it('treats Sizer display labels as the Timing optimization flow step', () => {
    expect(getStepMetadata('Sizer')?.path).toBe(StepEnum.TIMING_OPT)
    expect(sameFlowStepName('Sizer', 'Timing optimization')).toBe(true)
    expect(sameFlowStepName('timing optimization', StepEnum.TIMING_OPT)).toBe(true)
    expect(sameFlowStepName('Sizer', 'CTS')).toBe(false)
  })

  it('treats LEC display labels as their flow steps without cross-matching', () => {
    expect(getStepMetadata('Post-Route LEC')?.path).toBe(StepEnum.POST_ROUTE_LEC)
    expect(getStepMetadata('LEC')?.path).toBe(StepEnum.LEC)
    expect(sameFlowStepName('Post-Route LEC', 'postRouteLec')).toBe(true)
    expect(sameFlowStepName('LEC', StepEnum.LEC)).toBe(true)
    expect(sameFlowStepName('Post-Route LEC', 'lec')).toBe(false)
    expect(sameFlowStepName('LEC', StepEnum.POST_ROUTE_LEC)).toBe(false)
  })

  it('treats catalog applies names as the same flow step as workspace paths', () => {
    expect(sameFlowStepName('placement', 'place')).toBe(true)
    expect(sameFlowStepName('routing', 'route')).toBe(true)
    expect(sameFlowStepName('synthesis', 'Synthesis')).toBe(true)
    expect(sameFlowStepName('floorplan', 'Floorplan')).toBe(true)
    expect(sameFlowStepName('floorplan', 'preFloorplan')).toBe(false)
    expect(sameFlowStepName('all', 'Synthesis')).toBe(false)
    expect(sameFlowStepName('pdk', 'place')).toBe(false)
  })

  it('maps the shared floorplan catalog onto the persisted preFloorplan step', () => {
    expect(catalogAppliesToFlowStep('floorplan', StepEnum.PRE_FLOORPLAN)).toBe(true)
    expect(catalogAppliesToFlowStep('floorplan', StepEnum.FLOORPLAN)).toBe(true)
    expect(catalogAppliesToFlowStep('floorplan', StepEnum.MACRO_PLACEMENT)).toBe(false)
    expect(catalogAppliesToFlowStep('floorplan', StepEnum.POST_FLOORPLAN)).toBe(false)
    expect(catalogAppliesToFlowStep('placement', StepEnum.PLACEMENT)).toBe(true)
    expect(catalogAppliesToFlowStep('all', StepEnum.SYNTHESIS)).toBe(false)
  })

  it('keeps the staged Floorplan labels distinct while preserving their canonical paths', () => {
    expect(getStepMetadata('preFloorplan')).toMatchObject({
      label: 'Pre Floorplan',
      path: StepEnum.PRE_FLOORPLAN,
    })
    expect(getStepMetadata('macroPlacement')).toMatchObject({
      label: 'Macro Placement',
      path: StepEnum.MACRO_PLACEMENT,
    })
    expect(getStepMetadata('postFloorplan')).toMatchObject({
      label: 'Post Floorplan',
      path: StepEnum.POST_FLOORPLAN,
    })
  })
})

it('lists active steps in ECC order and resolves historical cards separately', () => {
  for (const step of ECC_FLOW_STEPS) {
    expect(isHistoricalStep(step)).toBe(false)
    expect(getStepMetadata(step)?.path).toBe(step)
  }
  for (const id of [...ECC_LEGACY_RETIRED_PERSISTED_STEPS, 'Sizer', 'lec@diff_opt']) {
    expect(isHistoricalStep(id)).toBe(true)
    if (!id.includes('@')) expect(getStepMetadata(id)).toBeDefined()
  }
  expect(formatStepToolName('placeopt')).toBe('PlaceOpt')
  expect(formatStepToolName('ecc-placeopt')).toBe('PlaceOpt')
  expect(formatStepToolName('dreamplace')).toBe('DreamPlace')
})

describe('formatStepToolName', () => {
  it('labels the Yosys LEC tool and falls back to the raw tool name', () => {
    expect(formatStepToolName('yosys_lec')).toBe('Yosys LEC')
    expect(formatStepToolName('YOSYS_LEC')).toBe('Yosys LEC')
    expect(formatStepToolName('unknown_tool')).toBe('unknown_tool')
    expect(formatStepToolName('')).toBe('')
  })
})

describe('step metadata ↔ flow step registry consistency', () => {
  it('covers every persisted ECC step name with metadata', () => {
    for (const step of flowStepRegistry) {
      for (const eccName of step.eccNames) {
        const metadata = getStepMetadata(eccName)
        expect(metadata).toBeDefined()
        // Metadata routes on the pre-rename path spelling; both spellings
        // must resolve to the same step (the step-directory rename in ECC).
        expect(eccFlowStepKey(metadata!.path)).toBe(eccFlowStepKey(eccName))
      }
    }
  })

  it('keeps StepEnum flow-step values mirrored in the registry', () => {
    // Legacy or non-flow members: RTL2GDS/Init pseudo-steps, the shared
    // Floorplan config key, and the retired GDS/Signoff/Abstract lef steps.
    const excluded = new Set([
      StepEnum.RTL2GDS,
      StepEnum.INIT,
      StepEnum.FLOORPLAN,
      StepEnum.GDS,
      StepEnum.SIGNOFF,
      StepEnum.ABSTRACT_LEF,
    ])
    // StepEnum holds the pre-rename spellings, eccNames the persisted ones,
    // and aliases extra ECC steps not in the pre-rename contract (e.g. diff_opt).
    const registryNames = new Set(
      flowStepRegistry.flatMap((step) =>
        [...step.eccNames, ...step.aliases].map((name) => eccFlowStepKey(name)),
      ),
    )
    for (const value of Object.values(StepEnum)) {
      if (excluded.has(value)) continue
      expect(registryNames.has(eccFlowStepKey(value))).toBe(true)
    }
  })

  it('derives flow-start-disabled steps from the registry', () => {
    expect([...FLOW_START_DISABLED_STEPS].sort()).toEqual(
      ['lec', 'post_route_lec', 'postlec', 'postRouteLec'].sort(),
    )
  })
})
