import { describe, expect, it } from 'vitest'
import {
  computeFloorplanDelta,
  extractFloorplanGeometry,
  formatMacroLocationTcl,
  macroFocusTarget,
  mergeMacroLocations,
  parseMacroPlacements,
  validateMacroPlacementDrafts,
} from './floorplanGeometry'

const db = {
  'Design Information': { design_name: 'gcd' },
  'Design Layout': {
    die_bounding_width: 60.2,
    die_bounding_height: 61.6,
    die_area: 3708.32,
    die_usage: 0.3389,
    core_bounding_width: 56.2,
    core_bounding_height: 57.6,
    core_area: 3237.12,
    core_usage: 0.3883,
    design_dbu: 1000,
  },
  'Design Statis': {
    num_instances: 429,
    num_iopins: 54,
    num_layers: 24,
    num_layers_routing: 7,
    num_layers_cut: 7,
    num_nets: 347,
    num_pdn: 2,
  },
  Instances: {
    clock: { num: 4, area: 28.08 },
    iopads: { num: 0, area: 0 },
    macros: { num: 0, area: 0 },
    stdcells: { num: 425, area: 1229 },
  },
}

describe('extractFloorplanGeometry', () => {
  it('reads ECC geometry, converts utilization ratios, and preserves zero counts', () => {
    const summary = extractFloorplanGeometry(JSON.stringify(db))!
    expect(summary.die).toMatchObject({ width: 60.2, height: 61.6, area: 3708.32 })
    expect(summary.die.utilization).toBeCloseTo(33.89)
    expect(summary.core).toMatchObject({ width: 56.2, height: 57.6, area: 3237.12 })
    expect(summary.core.utilization).toBeCloseTo(38.83)
    expect(summary).toMatchObject({
      dbu: 1000,
      instanceCount: 429,
      ioPins: 54,
      nets: 347,
      layers: 24,
      routingLayers: 7,
      cutLayers: 7,
      pdnNets: 2,
      instanceBreakdown: {
        clock: { count: 4, area: 28.08 },
        iopads: { count: 0, area: 0 },
        macros: { count: 0, area: 0 },
        stdcells: { count: 425, area: 1229 },
      },
      macros: [],
    })
  })

  it.each([
    null,
    undefined,
    '{partial',
    [],
    {},
    { 'Design Layout': { die_bounding_width: -1 } },
  ])('returns no geometry when a report has no dimensions (%j)', (input) =>
    expect(extractFloorplanGeometry(input)).toBeNull(),
  )

  it('preserves useful partial data alongside missing or malformed fields', () => {
    expect(
      extractFloorplanGeometry({
        'Design Layout': {
          die_bounding_width: '60.2',
          die_bounding_height: 61.6,
          core_bounding_width: false,
          core_bounding_height: Infinity,
          die_usage: 0,
          core_usage: -1,
          design_dbu: 0,
        },
        'Design Statis': { num_nets: 0, num_instances: true },
        Instances: { macros: { num: 2, area: ' ' } },
      }),
    ).toMatchObject({
      die: { width: 60.2, height: 61.6, area: null, utilization: 0 },
      core: { width: null, height: null, area: null, utilization: null },
      dbu: null,
      instanceCount: null,
      nets: 0,
      instanceBreakdown: { macros: { count: 2, area: null } },
    })
  })

  it('reads ECC placeInstance and positional and named Tcl macro commands', () => {
    const tcl = [
      '# ECC placement handoff',
      'placeInstance soc/u_ram[0] 15.25 6.5 MY',
      'setInstancePlacementStatus soc/u_ram[0] FIXED',
      'place_macro {test ram} -1.5 4 N',
      'set_macro_location -macro_name u_rom -location {20.4 30} \\',
      '  -orientation R180 -width 10 -height 12',
      'place_macro -name u_cache -x 0 -y 2 -orient FN',
      'place_macro malformed 1e999 0 N',
      'place_macro "test ram" -2 5 S',
    ].join('\n')

    expect(extractFloorplanGeometry(db, tcl)?.macros).toEqual([
      { name: 'soc/u_ram[0]', x: 15.25, y: 6.5, orient: 'MY', width: null, height: null },
      { name: 'test ram', x: -2, y: 5, orient: 'S', width: null, height: null },
      { name: 'u_rom', x: 20.4, y: 30, orient: 'R180', width: 10, height: 12 },
      { name: 'u_cache', x: 0, y: 2, orient: 'FN', width: null, height: null },
    ])
  })

  it('extracts JSON records and skips bad coordinates while keeping optional fields', () => {
    const placements = {
      macros: [
        { name: 'ram', x: 0, y: -3.5, width: 4, height: 8, orient: 'FS' },
        { instance: 'rom', x: 12, y: 0, width: -8, orientation: 'R90' },
        { name: '', x: 0, y: 0 },
        { name: 'bad', x: null, y: 0 },
      ],
    }
    const macros = extractFloorplanGeometry(db, JSON.stringify(placements))!.macros
    expect(macros).toEqual([
      { name: 'ram', x: 0, y: -3.5, width: 4, height: 8, orient: 'FS' },
      { name: 'rom', x: 12, y: 0, width: null, height: null, orient: 'R90' },
    ])
    expect(
      extractFloorplanGeometry(db, JSON.stringify(placements.macros))?.macros,
    ).toEqual(macros)
    expect(extractFloorplanGeometry(db, '{invalid')?.macros).toEqual([])
    expect(macroFocusTarget(macros[0], 1000)).toEqual({
      name: 'ram',
      bbox: [0, -3500, 4000, 4500],
    })
    expect(macroFocusTarget(macros[1], 1000)).toEqual({ name: 'rom' })
  })

  it('uses integer DBU bounds that enclose the footprint and skips out-of-range bounds', () => {
    const macro = { name: 'sram', x: -1.25, y: 0.25, width: 2, height: 1, orient: null }
    expect(macroFocusTarget(macro, 10)).toEqual({ name: 'sram', bbox: [-13, 2, 8, 13] })
    expect(macroFocusTarget(macro, null)).toEqual({ name: 'sram' })
    expect(macroFocusTarget(macro, 1e10)).toEqual({ name: 'sram' })
  })
})

describe('computeFloorplanDelta', () => {
  const current = extractFloorplanGeometry(db)!

  it('compares geometry and report counts using current minus baseline', () => {
    const baseline = extractFloorplanGeometry({
      'Design Layout': {
        ...db['Design Layout'],
        die_area: current.die.area! / 2,
        core_area: current.core.area! * 2,
        core_usage: 0.3673,
        core_bounding_height: 61,
      },
      'Design Statis': { num_instances: 420 },
      Instances: { macros: { num: 1 } },
    })
    const delta = computeFloorplanDelta(current, baseline)
    expect(delta).toMatchObject({
      dieAreaDelta: current.die.area! / 2,
      dieAreaPercentDelta: 100,
      coreAreaDelta: -current.core.area!,
      coreAreaPercentDelta: -50,
      instanceCountDelta: 9,
      macroCountDelta: -1,
      dimensionsChanged: true,
    })
    expect(delta.coreUtilizationDeltaPp).toBeCloseTo(2.1)
  })

  it('handles missing data, zero denominators, and sub-millimicron changes', () => {
    const baseline = extractFloorplanGeometry({
      'Design Layout': {
        die_bounding_width: 60.2005,
        die_bounding_height: 61.6,
        die_area: 0,
      },
    })
    expect(computeFloorplanDelta(current, baseline)).toEqual({
      dieAreaDelta: current.die.area,
      dieAreaPercentDelta: null,
      coreAreaDelta: null,
      coreAreaPercentDelta: null,
      coreUtilizationDeltaPp: null,
      instanceCountDelta: null,
      macroCountDelta: null,
      dimensionsChanged: false,
    })
    expect(computeFloorplanDelta(null, current)).toMatchObject({
      dieAreaDelta: null,
      dimensionsChanged: false,
    })
  })
})

describe('macro placement drafts', () => {
  const draft = { instance: ' sram ', x: ' 3.5 ', y: 0, orientation: 'MX90' }
  const bounds = { width: 10, height: 15 }

  it('normalizes valid drafts and treats out-of-bounds coordinates as warnings', () => {
    expect(validateMacroPlacementDrafts([draft], bounds)).toEqual({
      valid: true,
      entries: [{ instance: 'sram', x: 3.5, y: 0, orientation: 'MX90' }],
      errors: [],
      warnings: [],
    })
    expect(
      validateMacroPlacementDrafts([{ ...draft, x: -1, y: 16 }], bounds),
    ).toMatchObject({
      valid: true,
      warnings: ['Row 1 (sram) is outside the die bounds.'],
    })
    expect(
      validateMacroPlacementDrafts([{ ...draft, x: 10, y: 15 }], bounds).warnings,
    ).toEqual([])
  })

  it('reports duplicate, blank, nonnumeric, and invalid orientation rows', () => {
    const result = validateMacroPlacementDrafts([
      draft,
      { ...draft, instance: 'sram' },
      { ...draft, instance: ' ', x: NaN, y: '', orientation: 'N' },
    ])
    expect(result.valid).toBe(false)
    expect(result.errors).toEqual([
      'Row 2 repeats instance "sram".',
      'Row 3 requires an instance name.',
      'Row 3 requires finite X and Y coordinates.',
      'Row 3 requires a valid orientation.',
    ])
    expect(result.entries).toHaveLength(1)
    expect(validateMacroPlacementDrafts([]).valid).toBe(true)
  })

  it('formats the live Tcl preview and escapes Tcl substitutions in instance names', () => {
    expect(
      formatMacroLocationTcl([
        { instance: 'soc/ram', x: 3.5, y: -2, orientation: 'MY' },
        { instance: 'ram[0]', x: 0, y: 16, orientation: 'R90' },
      ]),
    ).toBe('placeInstance soc/ram 3.5 -2 MY\nplaceInstance ram\\[0\\] 0 16 R90')
    expect(formatMacroLocationTcl([])).toBe('')
  })
})

it('augments file placements and preserves known footprint dimensions through overrides', () => {
  const file = [
    'set_macro_location -name ram -x 1 -y 2 -width 4 -height 8 -orient R0',
    'placeInstance cache 3 4 R90',
  ].join('\n')
  const params = [
    { instance: 'ram', x: 5, y: 6, orientation: 'MX' },
    { instance: 'rom', x: 7, y: 8, orientation: 'R180' },
    { instance: 'invalid', x: null, y: 1 },
  ]
  const merged = mergeMacroLocations(parseMacroPlacements(file), params)
  expect(merged).toEqual([
    { name: 'ram', x: 5, y: 6, width: 4, height: 8, orient: 'MX' },
    { name: 'cache', x: 3, y: 4, width: null, height: null, orient: 'R90' },
    { name: 'rom', x: 7, y: 8, width: null, height: null, orient: 'R180' },
  ])
  expect(extractFloorplanGeometry(db, file, params)?.macros).toEqual(merged)
})

it('localizes macro validation errors and die bounds warnings', () => {
  const result = validateMacroPlacementDrafts(
    [
      { instance: '', x: -1, y: 2, orientation: 'bad' },
      { instance: 'ram', x: 1, y: 1, orientation: 'R0' },
      { instance: 'ram', x: '', y: 1, orientation: 'R0' },
    ],
    { width: 10, height: 10 },
    (_, zh) => zh,
  )
  expect(result.errors).toEqual([
    '第 1 行需要填写实例名称。',
    '第 1 行需要选择有效的朝向。',
    '第 3 行重复了实例 "ram"。',
    '第 3 行需要填写有效的 X 和 Y 坐标。',
  ])
  expect(result.warnings).toEqual(['第 1 行（未命名）超出芯片边界。'])
})
