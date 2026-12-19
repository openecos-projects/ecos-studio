import { readFileSync } from 'node:fs'
import { it, expect } from 'vitest'
import {
  estimatePhysicalImplementation as estimate,
  minimumRowArea,
  estimateBackendInflationSafetyWindow,
  macrosFit,
  resolveAgentPriors,
  type EccAreaMeasurementV1,
} from './index.js'

const m: EccAreaMeasurementV1 = JSON.parse(
  readFileSync(new URL('./__tests__/area.json', import.meta.url), 'utf8'),
)
const input = { measurement: m, targetProfile: 'mpc-frame' as const }
it.each([0.25, 0.5, 1, 2, 4])('solves the row capacity equation for W/H %s', (r) => {
  const a = minimumRowArea(11111, 0.7, r)
  expect(
    0.7 * ((1 - 1 / 58) * a - (2 / Math.sqrt(r) + 3.6 * Math.sqrt(r)) * Math.sqrt(a)),
  ).toBeCloseTo(11111, 6)
  const result = estimate({ ...input, aspectRatio: r, holdMarginNs: 0 })
  if (!result.scenarios) throw Error()
  expect(result.aProdSyn).toBeCloseTo(1.04 * m.mappedStdCellAreaUm2)
  expect(result.holdRepairAreaUm2).toBeGreaterThan(0)
  expect(result.boundaryPortBufferAreaUm2).toBeCloseTo(132 * 1.08)
  for (const s of Object.values(result.scenarios)) {
    const { totalDieAreaUm2, ...deltas } = s.waterfall
    expect(Object.values(deltas).reduce((a, b) => a + b, 0)).toBeCloseTo(totalDieAreaUm2)
    const p = s.waterfall.physicalAuxTapEndcapUm2
    expect(s.uOccupied).toBeCloseTo((result.dEndUm2 + p) / s.rowAreaUm2)
    expect(s.uMovable).toBeCloseTo(result.dEndUm2 / (s.rowAreaUm2 - p))
    expect(s.uPlacementPadded).toBeCloseTo(
      (result.dPlaceUm2 + s.eEffUm2) / (s.rowAreaUm2 - p),
    )
    expect(Math.max(s.uMovable, s.uPlacementPadded)).toBeLessThanOrEqual(
      s.targetUtilization + 1e-8,
    )
    for (const v of [s.coreBbox.widthUm / 0.2, s.coreBbox.heightUm / 1.8])
      expect(v).toBeCloseTo(Math.round(v))
  }
})
it('packs hard keepouts in two dimensions even with no logic', () => {
  const macros = [{ name: 'ram', widthUm: 600, heightUm: 400, count: 2 }]
  expect(macrosFit(macros, 693, 693)).toBe(false)
  expect(macrosFit(macros, 606, 812)).toBe(true)
  const measurement = { ...m, mappedStdCellAreaUm2: 0, mappedStdCellCount: 0 }
  expect(estimate({ ...input, measurement }).estimateStatus).toBe('empty_design')
  const plan = estimate({ ...input, measurement, hypotheticalMacros: macros })
  if (!plan.scenarios) throw Error()
  expect(plan.dEndUm2).toBe(0)
  expect(plan.scenarios.compact.coreBbox.heightUm).toBeGreaterThanOrEqual(812)
  expect(plan.implementationFeasibility).toBe('probe_recommended')
  expect(plan.requiresResynthesisForVerification).toBe(true)
})
it('blocks unknown cells and unmapped asynchronous memories', () => {
  for (const measurement of [
    {
      ...m,
      unresolvedInstances: [
        { master: 'other', category: 'unknown_cell' as const, count: 1 },
      ],
    },
    {
      ...m,
      status: 'unmapped_memory' as const,
      inferredMemories: [
        {
          name: 'ram',
          module: 'top',
          width: 32,
          depth: 4096,
          kibit: 128,
          totalBits: 131072,
          readPorts: 1,
          writePorts: 1,
          syncRead: false,
          hasWriteMask: true,
          estimatedDffLowerBoundUm2: 1200000,
        },
      ],
    },
  ]) {
    const result = estimate({ ...input, measurement })
    expect(result).toMatchObject({
      scenarios: null,
      dieAreaUm2: null,
      evidenceLevel: 'incomplete',
    })
    if (measurement.status === 'unmapped_memory')
      expect(result.warnings.join()).toContain('异步读')
    else expect(result.reasonCode).toBe('UNRESOLVED_MACRO_GEOMETRY')
  }
})
it('honors clockless evidence, prior fingerprints, IO mapping and frequency projections', () => {
  const priors = resolveAgentPriors({
    schema_version: 1,
    extensions: { area_estimator_v1: { mapping_bias_k_map: 1.1 } },
  })
  expect(priors.areaEstimatorV1.mappingBiasKMap).toBe(1.1)
  const result = estimate({
    ...input,
    priors,
    targetProfile: 'mpw',
    targetFrequencyMhz: 125,
    measurement: {
      ...m,
      clocks: { ...m.clocks, confirmedClockless: true },
      ports: { ...m.ports, totalPortBits: 173 },
      provenance: { ...m.provenance, pdkVersion: 'v1' },
    },
  })
  expect(result).toMatchObject({
    ctsAreaUm2: 0,
    fingerprintMatch: 'mismatched',
    ioMappingRequired: true,
    scenarioMode: 'fixed_mapping_projection',
    evidenceLevel: 'out_of_distribution',
  })
  expect(Object.keys(result.riskMatrix ?? {})).toHaveLength(7)
  expect(estimate(input).evidenceLevel).toBe('limited_evidence')
  expect(
    estimate({ ...input, measurement: { ...m, mappedStdCellCount: 54624 } })
      .evidenceLevel,
  ).toBe('out_of_distribution')
})

it('uses a single boundary contribution on the measured PPA path', () => {
  const plan = estimate(input)
  if (!plan.scenarios) throw Error()
  const legacy = estimateBackendInflationSafetyWindow({
    physicalInput: input,
    useMpc66: true,
    cellCount: 10,
  })
  expect(legacy.estimatedGrowthFactor).toBeCloseTo(plan.dEndUm2 / plan.aProdSyn)
  expect(legacy.recommendedCoreUtil).toBe(plan.scenarios.recommended.recommendedCoreUtil)
})
it('degrades requested cell padding on tight grids and honors a zero padding override', () => {
  const measurement = { ...m, mappedStdCellCount: 100 }
  const scenario = (util: number, sites = 1) =>
    estimate({
      ...input,
      measurement,
      cellPaddingSites: sites,
      overrideUtilizations: { recommended: util },
    }).scenarios?.recommended
  expect(scenario(0.55)?.eEffUm2).toBe(72)
  expect(scenario(0.8)?.eEffUm2).toBe(36)
  expect(scenario(1)?.eEffUm2).toBe(0)
  expect(scenario(0.55, 0)?.eEffUm2).toBe(0)
})

it('keeps configured free floorplan and small block caution separate from capacity', () => {
  const measurement = { ...m, mappedStdCellAreaUm2: 774 }
  const free = { measurement, targetProfile: 'free' as const }
  const plan = estimate({ ...free, targetCoreUtil: 0.55 })
  if (!plan.scenarios) throw Error()
  expect(plan.scenarios).toEqual(estimate(free).scenarios)
  expect(plan.configuredFloorplan?.coreAreaUm2).toBeCloseTo(774 / 0.55)
  expect(plan.configuredFloorplan?.dieAreaUm2).toBeCloseTo(
    (Math.sqrt(774 / 0.55) + 4) ** 2,
  )
  expect(plan.warnings.join()).toContain('3×')
  expect(
    estimate({
      ...free,
      measurement: { ...measurement, mappedStdCellAreaUm2: 1500 },
    }).warnings.join(),
  ).not.toContain('3×')
  expect(estimate({ ...input, targetCoreUtil: 0.55 })).not.toHaveProperty(
    'configuredFloorplan',
  )
  expect(estimate({ ...free, targetCoreUtil: 0 })).not.toHaveProperty(
    'configuredFloorplan',
  )
})
