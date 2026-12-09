import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  ECC_STEP_DIRECTORIES,
  ECC_STEP_FLOW_INDEX,
  eccStaTimingIssuesPath,
  eccStepAnalysisPaths,
  eccStepDirectoryBase,
  eccStepDirectoryCanonical,
  eccStepLegacyDirectory,
  resolveEccStepDirectory,
} from './eccStepDirectories'

// The golden contract generated from the Python owner
// (ecos_agent/workspace/flow_layout.py); the Python suite pins the same file
// in tests/workspace/test_flow_layout.py.
const GOLDEN_PATH = fileURLToPath(
  new URL(
    '../../../../../agent/tests/optimization/fixtures/step_directories.json',
    import.meta.url,
  ),
)
const golden = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) as Record<
  string,
  { persisted: string; tool: string; base: string; legacy: string[] }
>

describe('ECC_STEP_DIRECTORIES', () => {
  it('matches the shared golden contract', () => {
    expect(ECC_STEP_DIRECTORIES).toEqual(golden)
  })

  it('pins the canonical rtl2gds chain positions', () => {
    // Owner: ecc/chipcompiler/rtl2gds/builder.py::_RTL2GDS_CHAIN (1-based).
    // `lec` and `defview` are not chain members and have no canonical index.
    expect(ECC_STEP_FLOW_INDEX).toEqual({
      Synthesis: 1,
      preFloorplan: 2,
      macroPlacement: 3,
      postFloorplan: 4,
      preplace: 5,
      place: 6,
      diff_opt: 7,
      diff_sizing: 8,
      CTS: 9,
      legalization: 10,
      'Timing optimization': 11,
      route: 12,
      filler: 13,
      lvs: 14,
      drc: 15,
      antennaCheck: 16,
      postRouteLec: 17,
      RCX: 18,
      sta: 19,
      powerAnalysis: 20,
      emir: 21,
      Harden: 22,
    })
    expect(
      Object.keys(ECC_STEP_DIRECTORIES).filter((step) => !(step in ECC_STEP_FLOW_INDEX)),
    ).toEqual(['lec', 'defview'])
  })
})

describe('step directory spellings', () => {
  it('spells the canonical, legacy, and base directories', () => {
    expect(eccStepDirectoryCanonical('place')).toBe('06_placement_dreamplace')
    expect(eccStepDirectoryCanonical('placement')).toBe('06_placement_dreamplace')
    expect(eccStepDirectoryCanonical('sta')).toBe('19_sta_ecc')
    expect(eccStepDirectoryCanonical('Harden')).toBe('22_harden_ecc')
    expect(eccStepDirectoryBase('CTS')).toBe('cts_ecc')
    expect(eccStepLegacyDirectory('CTS')).toBe('CTS_ecc')
    expect(eccStepLegacyDirectory('sta')).toBe('sta_ecc')
    // Non-chain steps have no canonical index.
    expect(eccStepDirectoryCanonical('lec')).toBe('lec_kepler_formal')
  })

  it('rejects unknown steps', () => {
    expect(() => eccStepDirectoryBase('unknown')).toThrow(/Unknown ECC step/)
  })
})

describe('resolveEccStepDirectory', () => {
  it('prefers the directory the flow record records, in either spelling', () => {
    expect(
      resolveEccStepDirectory('place', [
        { name: 'placement', directory: '07_placement_dreamplace' },
      ]),
    ).toBe('07_placement_dreamplace')
    expect(
      resolveEccStepDirectory('place', [
        { name: 'place', directory: 'place_dreamplace' },
      ]),
    ).toBe('place_dreamplace')
    // Recorded values are single directory names, but tolerate path shapes.
    expect(
      resolveEccStepDirectory('sta', [{ name: 'sta', directory: '/ws/19_sta_ecc/' }]),
    ).toBe('19_sta_ecc')
  })

  it('falls back to the pre-rename stems for ledgers without recorded directories', () => {
    const legacyFlow = [
      { name: 'Synthesis', state: 'Success' },
      { name: 'place', state: 'Success' },
      { name: 'sta', state: 'Success' },
    ]
    expect(resolveEccStepDirectory('place', legacyFlow)).toBe('place_dreamplace')
    expect(resolveEccStepDirectory('Synthesis', legacyFlow)).toBe('Synthesis_yosys')
    expect(resolveEccStepDirectory('sta', legacyFlow)).toBe('sta_ecc')
  })

  it('uses the canonical spelling for a directoryless request', () => {
    expect(resolveEccStepDirectory('route')).toBe('12_routing_ecc')
    expect(resolveEccStepDirectory('route', [])).toBe('12_routing_ecc')
    expect(resolveEccStepDirectory('route', [{ name: 'route' }])).toBe('route_ecc')
  })

  it('ignores records of other steps and unknown names', () => {
    expect(
      resolveEccStepDirectory('sta', [
        { name: 'placement', directory: '06_placement_dreamplace' },
        { name: 'lec@cts', directory: '10_lec@cts_kepler_formal' },
      ]),
    ).toBe('19_sta_ecc')
  })
})

describe('analysis artifact paths', () => {
  it('builds the trio under the resolved directory', () => {
    expect(eccStepAnalysisPaths('lvs')).toEqual({
      metricsPath: '14_lvs_ecc/analysis/qor_metrics.json',
      summaryPath: '14_lvs_ecc/analysis/qor_summary.json',
      hotspotsPath: '14_lvs_ecc/analysis/qor_hotspots.json',
    })
    expect(
      eccStepAnalysisPaths('lvs', [{ name: 'lvs', directory: '05_lvs_ecc' }]).metricsPath,
    ).toBe('05_lvs_ecc/analysis/qor_metrics.json')
    expect(eccStaTimingIssuesPath()).toBe('19_sta_ecc/analysis/sta_timing_issues.json')
    expect(eccStaTimingIssuesPath([{ name: 'sta', state: 'Success' }])).toBe(
      'sta_ecc/analysis/sta_timing_issues.json',
    )
  })
})
