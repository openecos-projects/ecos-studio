import { expect, it } from 'vitest'
import { fixture } from './fixture'

it('keeps zero VDD drop and VSS ground bounce distinct without a legacy aggregate', async (ctx) => {
  const { put, read } = await fixture(ctx)
  await put('emir_ecc/feature/emir.step.json', {
    emir: {
      emir_vdd_worst_drop_ratio: 0,
      emir_vss_worst_bounce_ratio: 0.04,
    },
  })
  expect((await read('power')).power?.emir).toMatchObject({
    available: true,
    vddWorstDropRatio: 0,
    vssWorstBounceRatio: 0.04,
    irDropRatio: 0.04,
  })
})

it('prefers structured power and EMIR fields, including explicit zero and empty results', async (ctx) => {
  const { put, read } = await fixture(ctx)
  await put('19_power_analysis_ecc/feature/power_analysis.step.json', {
    operating_voltage_v: 1.2,
    power_summary: { internal_uw: 10, switching_uw: 5, dynamic_uw: 15, leakage_uw: 5 },
    total_uw: 20,
    power_groups: [
      {
        group: 'clock_network',
        internal_uw: 6,
        switching_uw: 2,
        leakage_uw: 1,
        total_uw: 9,
        percent: 45,
        attrs: 'i',
      },
    ],
  })
  await put(
    '19_power_analysis_ecc/report/power_analysis.rpt',
    'Global Operating Voltage = 99',
  )
  await put('20_emir_ecc/feature/emir.step.json', {
    emir: {
      emir_ir_drop_ratio: 0.02,
      emir_em_violation_count: 0,
      technology_is_synthetic: false,
      exploratory: false,
      supply_coverage: {
        allow_unmapped_pg_pins: false,
        total_explicit_supply_power_w: 3,
        power_side_analyzed_w: 3,
        coverage_percent: 100,
      },
      em_summary: {
        applicable: 100,
        evaluated: 99,
        no_rule: 1,
        invalid_input: 0,
        excluded: 0,
        violations: 0,
        coverage_percent: 99,
        threshold_percent: 90,
      },
      top_ir_hotspots: [
        {
          voltage_v: 1.176,
          ideal_voltage_v: 1.2,
          drop_mv: 24,
          drop_percent: 2,
          net: 'VDD',
          x_um: 1,
          y_um: 2,
          layer: 'MET1',
        },
      ],
      top_em_hotspots: [
        {
          kind: 'via',
          layer: 'VIA2',
          em_ratio_percent: 0.5,
          current_a: 1e-5,
          net: 'VSS',
          x1_um: 10,
          y1_um: 20,
        },
      ],
    },
  })
  await put('20_emir_ecc/report/ir.rpt', '# EXPLORATORY\n0 1 VDD (1,2) M1')
  await put('config/emir_ecc.json', {
    technology_file_path: 'ics55_synthetic.tech',
    allow_unmapped_pg_pins: true,
  })
  const { power } = await read('power')
  expect(power?.power).toMatchObject({
    sourceKind: 'step_json',
    operatingVoltageV: 1.2,
    totalUw: 20,
    dynamicPct: 75,
    leakagePct: 25,
    groups: [
      {
        group: 'clock_network',
        internalUw: 6,
        switchingUw: 2,
        leakageUw: 1,
        totalUw: 9,
        percent: 45,
        attrs: 'i',
      },
    ],
  })
  expect(power?.emir).toMatchObject({
    sourceKind: 'step_json',
    exploratory: false,
    technologyIsSynthetic: false,
    irDropRatio: 0.02,
    emViolationCount: 0,
    supplyCoverage: { coveragePercent: 100 },
    emSummary: { noRule: 1, coveragePercent: 99 },
    topIrHotspots: [{ dropMv: 24, dropPercent: 2, xUm: 1 }],
    topEmHotspots: [{ kind: 'via', widthUm: null, currentA: 1e-5 }],
  })
})

it('reads the native power table with independent column and summary units', async (ctx) => {
  const { put, read } = await fixture(ctx)
  await put(
    'powerAnalysis_ecc/report/power_analysis.rpt',
    [
      'Global Operating Voltage = 1.2',
      'Dynamic Power Units = 1mW',
      'Leakage Power Units = 1nW',
      'Cell Internal Power = 1.0161 mW',
      'Net Switching Power = 600.8317 uW',
      'Total Dynamic Power = 1.6170 mW',
      'Cell Leakage Power = 175556.4 nW',
      'clock_network 0.6319 0.1592 16164.8604 0.8073  ( 45.04%)  i',
      'register 4.9390e-02 1.4322e-02 27781.5325 9.1494e-02 ( 5.10%)',
      'malformed NaN 0 0 0 (0%)',
      'Total 1.0161 mW 0.6008 mW 175556.4091 nW 1.7925 mW',
    ].join('\n'),
  )
  const { power } = await read('power')
  expect(power?.power).toMatchObject({
    available: true,
    sourceKind: 'legacy_report',
    operatingVoltageV: 1.2,
    internalUw: 1016.1,
    switchingUw: 600.8317,
    dynamicUw: 1617,
    totalUw: 1792.5,
  })
  expect(power?.power.leakageUw).toBeCloseTo(175.5564)
  expect(power?.power.groups).toHaveLength(2)
  expect(power?.power.groups[0]).toMatchObject({
    group: 'clock_network',
    internalUw: 631.9,
    attrs: 'i',
  })
  expect(power?.power.groups[0].totalUw).toBeCloseTo(807.3)
  expect(power?.power.groups[0].leakageUw).toBeCloseTo(16.1648604)
  expect(power?.power.groups[1].internalUw).toBeCloseTo(49.39)
  await put('powerAnalysis_ecc/feature/powerAnalysis.step.json', {
    power_summary: { dynamic_uw: 1600 },
  })
  expect((await read('power')).power?.power).toMatchObject({
    dynamicUw: 1600,
    sourceKind: 'legacy_report',
    operatingVoltageV: 1.2,
  })
})

it('normalizes supply drop and ground bounce, wire and via rows, coverage, and synthetic technology', async (ctx) => {
  const { put, read } = await fixture(ctx)
  await put('config/emir_ecc.json', {
    technology_file_path: '/untrusted/ics55_synthetic.tech',
  })
  await put(
    'emir_ecc/report/ir.rpt',
    [
      '# EXPLORATORY: unmapped PG pins allowed',
      '0.015 0.000 VSS ( 10.25,   20.5) MET2',
      '1.17 1.20 VDD (1, 2) MET1',
      'oops 1.2 VDD (1, 2) MET1',
    ].join('\n'),
  )
  await put(
    'emir_ecc/report/em.rpt',
    [
      'MET1 (411.8,550.8 412.1,550.8) 0.30727% 9.218102e-07 VDD 0.3 0.000',
      'via VIA1 (1, 2) 110% 3e-5 VSS (1,1 2,2) UP 0.000',
    ].join('\n'),
  )
  await put(
    'emir_ecc/report/em_summary.csv',
    'applicable,evaluated,no_rule,invalid_input,excluded,violations,coverage_percent,threshold_percent\n100,95,3,1,1,1,95,90',
  )
  await put(
    'emir_ecc/report/supply_coverage.rpt',
    [
      '# comment',
      'allow_unmapped_pg_pins 1',
      'total_explicit_supply_power_w 0.002',
      'power_side_analyzed_w 0.0015',
      'unmapped_ground_current_a 2.8e-05',
      'supplies_without_both_contacts 2',
    ].join('\n'),
  )
  const emir = (await read('power')).power!.emir
  expect(emir).toMatchObject({
    sourceKind: 'legacy_report',
    technologyIsSynthetic: true,
    exploratory: true,
    emViolationCount: 1,
    supplyCoverage: {
      allowUnmappedPgPins: true,
      coveragePercent: 75,
      unmappedGroundCurrentA: 2.8e-5,
      suppliesWithoutBothContacts: 2,
    },
    emSummary: { thresholdPercent: 90, coveragePercent: 95, invalidInput: 1, noRule: 3 },
    topEmHotspots: [
      { kind: 'via', layer: 'VIA1', widthUm: null, x2Um: null, emRatioPercent: 110 },
      { kind: 'wire', widthUm: 0.3, x2Um: 412.1, currentA: 9.218102e-7 },
    ],
  })
  expect(emir.topIrHotspots[0].dropMv).toBeCloseTo(30)
  expect(emir.topIrHotspots[1]).toMatchObject({
    net: 'VSS',
    dropMv: 15,
    dropPercent: 1.25,
  })
  expect(emir.irDropRatio).toBeCloseTo(0.025)
  await put('emir_ecc/feature/emir.step.json', {
    emir: { emir_ir_drop_ratio: 0.01, emir_em_violation_count: 0 },
  })
  expect((await read('power')).power?.emir).toMatchObject({
    irDropRatio: 0.01,
    emViolationCount: 0,
    sourceKind: 'legacy_report',
  })
})
