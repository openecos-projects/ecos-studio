import { describe, expect, it } from 'vitest'
import { extractFloorplanGeometry, macroFocusTarget } from './floorplanGeometry'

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
