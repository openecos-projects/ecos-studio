import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  ECC_POST_HARDEN_STEPS,
  ECC_POST_HARDEN_STEP_DIRECTORIES,
  ECC_STEP_DIRECTORIES,
  ECC_STEP_FLOW_INDEX,
  eccStaTimingIssuesPath,
  eccStepAnalysisPaths,
  eccStepDirectoryBase,
  eccStepDirectoryCanonical,
  eccStepLegacyDirectory,
  isEccFlowStepName,
  resolveEccStepDirectory,
  resolveEccStepName,
} from './eccStepDirectories'

const GOLDEN_PATH = fileURLToPath(
  new URL('./fixtures/step_directories.json', import.meta.url),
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

it('resolves the separate KLayout vocabulary without extending the default chain', () => {
  const fixture = new URL('./fixtures/post_harden_step_directories.json', import.meta.url)
  const optional = JSON.parse(readFileSync(fixture, 'utf8'))
  expect(ECC_POST_HARDEN_STEPS).toEqual(Object.keys(optional))
  expect(ECC_POST_HARDEN_STEP_DIRECTORIES).toEqual(optional)
  ECC_POST_HARDEN_STEPS.forEach((step, i) => {
    expect(ECC_STEP_DIRECTORIES[step]).toBeUndefined()
    expect(isEccFlowStepName(step)).toBe(true)
    expect(resolveEccStepDirectory(step)).toBe(23 + i + '_' + optional[step].base)
    expect(resolveEccStepDirectory(step, [{ name: step }])).toBe(optional[step].base)
    expect(
      resolveEccStepDirectory(step, [
        { name: step, directory: '18_old' },
        { name: step, directory: '20_latest' },
      ]),
    ).toBe('20_latest')
  })
})

it('prefers ECC macro placement and honors both historical DreamPlace directories', () => {
  expect(resolveEccStepDirectory('macroPlacement')).toBe('03_macro_placement_ecc')
  expect(resolveEccStepDirectory('macro_placement', [{ name: 'macro_placement' }])).toBe(
    'macro_placement_ecc',
  )
  for (const legacy of ['macroPlacement_dreamplace', 'macro_placement_dreamplace']) {
    expect(
      resolveEccStepDirectory('macroPlacement', [
        { name: 'macroPlacement', directory: '03_macro_placement_ecc' },
        { name: 'macro_placement', directory: legacy },
      ]),
    ).toBe(legacy)
  }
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

  it('dates a directoryless ledger by the matched record spelling', () => {
    // A record naming the step in the persisted spelling belongs to a
    // post-rename tree; one using the RPC-era spelling predates the rename.
    expect(resolveEccStepDirectory('place', [{ name: 'placement' }])).toBe(
      'placement_dreamplace',
    )
    expect(resolveEccStepDirectory('Harden', [{ name: 'harden' }])).toBe('harden_ecc')
    expect(resolveEccStepDirectory('Harden', [{ name: 'Harden' }])).toBe('Harden_ecc')
    expect(resolveEccStepDirectory('antennaCheck', [{ name: 'antenna_check' }])).toBe(
      'antenna_check_ecc',
    )
    expect(resolveEccStepDirectory('antennaCheck', [{ name: 'antennaCheck' }])).toBe(
      'antennaCheck_ecc',
    )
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

describe('isEccFlowStepName', () => {
  it('recognizes catalog steps under either spelling', () => {
    expect(isEccFlowStepName('place')).toBe(true)
    expect(isEccFlowStepName('placement')).toBe(true)
    expect(isEccFlowStepName('Timing optimization')).toBe(true)
    expect(isEccFlowStepName('timing_optimization')).toBe(true)
    expect(isEccFlowStepName('diff_opt')).toBe(true)
  })

  it('rejects names outside the pinned catalog', () => {
    expect(isEccFlowStepName('Floorplan')).toBe(false)
    expect(isEccFlowStepName('lec@cts')).toBe(false)
    expect(isEccFlowStepName('custom_future_step')).toBe(false)
    expect(isEccFlowStepName('')).toBe(false)
  })
})

describe('resolveEccStepName', () => {
  // Mirrors StepDirectoryLayout.step_name in the Python owner: the spelling
  // the ledger persists for per-step file names (feature/cts.step.json,
  // output/<design>_harden.gds), era-aware.
  it('returns the name the flow record records, in either spelling', () => {
    expect(
      resolveEccStepName('Harden', [{ name: 'harden', directory: '22_harden_ecc' }]),
    ).toBe('harden')
    expect(resolveEccStepName('Harden', [{ name: 'Harden' }])).toBe('Harden')
    expect(resolveEccStepName('placement', [{ name: 'place' }])).toBe('place')
    expect(resolveEccStepName('place', [{ name: 'placement', state: 'Success' }])).toBe(
      'placement',
    )
  })

  it('keeps the RPC-era spelling for ledgers without recorded directories', () => {
    const legacyFlow = [
      { name: 'Synthesis', state: 'Success' },
      { name: 'place', state: 'Success' },
    ]
    expect(resolveEccStepName('Harden', legacyFlow)).toBe('Harden')
    expect(resolveEccStepName('place', legacyFlow)).toBe('place')
  })

  it('uses the persisted spelling once the ledger records directories', () => {
    expect(
      resolveEccStepName('Harden', [
        { name: 'place', directory: '06_placement_dreamplace' },
        { name: 'sta', state: 'Success' },
      ]),
    ).toBe('harden')
  })

  it('passes unknown steps and empty ledgers through', () => {
    expect(resolveEccStepName('Harden')).toBe('Harden')
    expect(resolveEccStepName('Harden', [])).toBe('Harden')
    expect(resolveEccStepName('lec@cts', [{ name: 'lec@cts' }])).toBe('lec@cts')
    expect(
      resolveEccStepName('lec@cts', [
        { name: 'place', directory: '06_placement_dreamplace' },
      ]),
    ).toBe('lec@cts')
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
