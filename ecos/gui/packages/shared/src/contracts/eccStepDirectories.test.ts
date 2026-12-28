import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { ECC_LEGACY_RETIRED_FLOW_STEPS } from './eccFlowSteps'
import { describe, expect, it } from 'vitest'

import {
  ECC_POST_HARDEN_STEPS,
  ECC_POST_HARDEN_STEP_DIRECTORIES,
  ECC_STEP_DIRECTORIES,
  ECC_STEP_FLOW_INDEX,
  eccStaTimingIssuesPath,
  eccStepAnalysisPaths,
  eccStepDirectoryCanonical,
  resolveEccStepDirectory,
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
      place: 5,
      CTS: 6,
      route: 7,
      filler: 8,
      lvs: 9,
      drc: 10,
      antennaCheck: 11,
      postRouteLec: 12,
      RCX: 13,
      sta: 14,
      powerAnalysis: 15,
      emir: 16,
      Harden: 17,
    })
    expect(
      Object.keys(ECC_STEP_DIRECTORIES)
        .filter((step) => !(step in ECC_STEP_FLOW_INDEX))
        .sort(),
    ).toEqual(['lec', 'defview', ...ECC_LEGACY_RETIRED_FLOW_STEPS].sort())
  })
})

it('resolves the separate KLayout vocabulary without extending the default chain', () => {
  const fixture = new URL('./fixtures/post_harden_step_directories.json', import.meta.url)
  const optional = JSON.parse(readFileSync(fixture, 'utf8'))
  expect(ECC_POST_HARDEN_STEPS).toEqual(Object.keys(optional))
  expect(ECC_POST_HARDEN_STEP_DIRECTORIES).toEqual(optional)
  ECC_POST_HARDEN_STEPS.forEach((step, i) => {
    expect(ECC_STEP_DIRECTORIES[step]).toBeUndefined()
    expect(resolveEccStepDirectory(step)).toBe(18 + i + '_' + optional[step].base)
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
  it('spells canonical step directories', () => {
    expect(eccStepDirectoryCanonical('place')).toBe('05_placement_placeopt')
    expect(eccStepDirectoryCanonical('placement')).toBe('05_placement_placeopt')
    expect(eccStepDirectoryCanonical('sta')).toBe('14_sta_ecc')
    expect(eccStepDirectoryCanonical('Harden')).toBe('17_harden_ecc')
    // Non-chain steps have no canonical index.
    expect(eccStepDirectoryCanonical('lec')).toBe('lec_kepler_formal')
  })

  it('resolves both physical chains and honors alternate macro tools', () => {
    const old = [
      'preplace',
      'placement',
      'diff_opt',
      'diff_sizing',
      'cts',
      'legalization',
      'timing_optimization',
      'routing',
    ].map((name) => ({ name }))
    expect(old.map(({ name }) => resolveEccStepDirectory(name, old))).toEqual([
      'preplace_sizer',
      'placement_dreamplace',
      'diff_opt_dreamplace',
      'diff_sizing_dreamplace',
      'cts_ecc',
      'legalization_dreamplace',
      'timing_optimization_sizer',
      'routing_ecc',
    ])
    expect(resolveEccStepDirectory('CTS', [{ name: 'CTS' }])).toBe('CTS_ecc')
    expect(
      resolveEccStepDirectory('macroPlacement', [
        { name: 'macro_placement', tool: 'placeopt' },
      ]),
    ).toBe('macro_placement_placeopt')
    expect(
      ['place', 'CTS', 'route', 'filler', 'Harden'].map((step) =>
        resolveEccStepDirectory(step),
      ),
    ).toEqual([
      '05_placement_placeopt',
      '06_cts_placeopt',
      '07_routing_placeopt',
      '08_filler_ecc',
      '17_harden_ecc',
    ])
    const indexed = [
      ...old,
      { name: 'legalization', directory: '10_legalization_dreamplace' },
    ]
    expect(resolveEccStepDirectory('route', indexed)).toBe('12_routing_ecc')
    expect(resolveEccStepDirectory('Harden', indexed)).toBe('22_harden_ecc')
  })

  it('fills missing indexed paths in a 21-step ledger without shifting past CTS', () => {
    const steps = [
      { name: 'placement', directory: '06_placement_dreamplace' },
      { name: 'diff_sizing' },
      { name: 'cts' },
      { name: 'routing' },
      { name: 'harden' },
    ]
    expect(resolveEccStepDirectory('diff_sizing', steps)).toBe(
      '07_diff_sizing_dreamplace',
    )
    expect(resolveEccStepDirectory('CTS', steps)).toBe('08_cts_ecc')
    expect(resolveEccStepDirectory('route', steps)).toBe('11_routing_ecc')
    expect(resolveEccStepDirectory('Harden', steps)).toBe('21_harden_ecc')
  })

  it('rejects unknown steps', () => {
    expect(() => resolveEccStepDirectory('unknown')).toThrow(/Unknown ECC step/)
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
      'placement_placeopt',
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
    expect(resolveEccStepDirectory('route')).toBe('07_routing_placeopt')
    expect(resolveEccStepDirectory('route', [])).toBe('07_routing_placeopt')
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
      metricsPath: '09_lvs_ecc/analysis/qor_metrics.json',
      summaryPath: '09_lvs_ecc/analysis/qor_summary.json',
      hotspotsPath: '09_lvs_ecc/analysis/qor_hotspots.json',
    })
    expect(
      eccStepAnalysisPaths('lvs', [{ name: 'lvs', directory: '05_lvs_ecc' }]).metricsPath,
    ).toBe('05_lvs_ecc/analysis/qor_metrics.json')
    expect(eccStaTimingIssuesPath()).toBe('14_sta_ecc/analysis/sta_timing_issues.json')
    expect(eccStaTimingIssuesPath([{ name: 'sta', state: 'Success' }])).toBe(
      'sta_ecc/analysis/sta_timing_issues.json',
    )
  })
})
