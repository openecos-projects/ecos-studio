import { ics55V2Corners } from '../../../../fixtures/ics55V2Corners'
import { expect, it } from 'vitest'
import { fixture } from './fixture'

it('converts CTS network and longest net DBU to µm once using the workspace scale', async (ctx) => {
  const { put, read } = await fixture(ctx)
  const cts = '06_cts_placeopt/feature/cts'
  await put(cts + '.step.json', {
    cts: { total_clock_wirelength: 143025660, max_clock_wirelength: 427037 },
  })
  const lengths = async () => (await read('timing')).timing?.cts
  const expected = { totalClockWirelength: 143025.66, maxClockWirelength: 427.037 }
  expect(await lengths()).toMatchObject(expected)
  await put(cts + '.db.json', { 'Design Layout': { design_dbu: -1 } })
  await put('07_routing_placeopt/feature/routing.db.json', {
    'Design Layout': { design_dbu: 2000 },
  })
  expect(await lengths()).toMatchObject({
    totalClockWirelength: 71512.83,
    maxClockWirelength: 213.5185,
  })
  await put(cts + '.db.json', { 'Design Layout': { design_dbu: 1000 } })
  expect(await lengths()).toMatchObject(expected)
  await put(cts + '.db.json', { dbSummary: { design_dbu: 500 } })
  await put(cts + '.step.json', { cts: { total_clock_wirelength: 500 } })
  expect(await lengths()).toMatchObject({
    totalClockWirelength: 1,
    maxClockWirelength: null,
  })
})

it('reads all 13 ics55-v2 summaries and path files across STA batches', async (ctx) => {
  const { put, read } = await fixture(ctx)
  const feature = '42_sta_ecc/feature/'
  await put(feature + 'sta.step.json', {
    sta: {
      loaded_corners: ics55V2Corners,
      signoff_metrics: {
        coverage: { missing_corners: [], unparseable_corners: [] },
        corners: ics55V2Corners.map((sta_corner) => ({
          sta_corner,
          rc_corner: sta_corner.split('/')[1],
          availability: 'available',
        })),
      },
    },
  })
  for (const [i, corner] of ics55V2Corners.entries()) {
    await put(feature + corner + '/qor_summary.json', {
      summary: { setup: { wns: -i - 1 }, hold: { wns: i } },
    })
    await put(feature + corner + '/timing_paths.json', {
      corner,
      paths: [{ path_id: corner, analysis_type: 'setup', slack_ns: -i - 1 }],
    })
  }
  const { timing } = await read('timing')
  expect(timing?.loadedCorners).toEqual(ics55V2Corners)
  expect(timing?.missingCorners).toEqual([])
  expect(timing?.corners).toHaveLength(13)
  expect(
    timing?.corners.map((c) => [
      c.corner,
      c.setup.wnsNs,
      c.hold.wnsNs,
      timing.pathsByCorner[c.corner][0]?.pathId,
    ]),
  ).toEqual(ics55V2Corners.map((corner, i) => [corner, -i - 1, i, corner]))
})

it('uses only executed STA corners for timing and RCX even in a power-only request', async (ctx) => {
  const { put, read } = await fixture(ctx)
  const executed = ['MAX_125/Cworst', 'MIN_m40/RCbest', 'TYP_25/TYPICAL']
  const missing = 'MIN_m40/Cworst'
  await put('42_sta_ecc/feature/sta.step.json', {
    constraints: { sdc: { target_frequency_mhz: 72 } },
    sta: {
      loaded_corners: executed,
      missing_corners: [missing],
      signoff_metrics: {
        corners: [
          {
            sta_corner: executed[0],
            rc_corner: 'Cworst',
            configured_role: 'MAX',
            process_corner: 'SS',
            temperature_c: 125,
          },
          { sta_corner: executed[1], rc_corner: 'RCbest', temperature_c: -40 },
          { sta_corner: executed[2], rc_corner: 'TYPICAL', temperature_c: 25 },
          {
            sta_corner: missing,
            availability: 'missing',
            rc_corner: 'Cworst',
            temperature_c: -40,
          },
        ],
        frequency: { minimum_mhz: 74, corner: executed[0] },
        drv: { status: 'blocked', max_transition_violation_count: 439 },
      },
    },
  })
  const feature = '42_sta_ecc/feature/MAX_125/Cworst/'
  const setup = { wns: 0.311, tns: 0, nvp: 0, frequency_mhz: 74 }
  await put(feature + 'qor_summary.json', {
    summary: { setup, hold: { wns: 0.481 } },
    path_groups: [{ name: 'core_clk', setup, hold: null }],
  })
  const stages = [1, 2, 3, 4, 5, 6, -1, -2, null].map((delay, i) => ({
    kind: i % 2 === 0 ? 'cell_arc' : 'net_arc',
    incremental_delay_ns: delay,
    pin: 'p' + i,
    transition: 'rise',
  }))
  await put(feature + 'timing_paths.json', {
    paths: [
      ...Array.from({ length: 104 }, (_, i) => ({
        path_id: String(i),
        analysis_type: 'hold',
        slack_ns: i,
      })),
      {
        path_id: 'worst',
        analysis_type: 'setup',
        slack_ns: -0.5,
        launch_clock_network_delay_ns: 0.75,
        capture_clock_network_delay_ns: 0.5,
        cppr_ns: 0.1,
        stages,
      },
    ],
  })
  await put('06_cts_placeopt/feature/cts.step.json', {
    cts: {
      buffer_num: 760,
      timing_quality: {
        worst_optimized_skew_ns: 0.15,
        target_unmet_count: 1,
        clocks: [{ clock: 'core_clk', target_met: false, sink_count: 23 }],
      },
    },
  })
  const names = [
    'Cworst_125C',
    'Cworst_m40C',
    'RCbest_m40C',
    'RCbest_125C',
    'TYPICAL_25C',
    'TYPICAL',
    'Cbest_125C',
  ]
  await put('RCX_ecc/feature/RCX.step.json', {
    rcx: {
      electrical_summary: {
        corners: names.map((corner) => ({
          corner,
          coupling_capacitance_ff: 2,
          total_capacitance_ff: 8,
        })),
      },
      signoff_metrics: { parasitic_envelope: { worst_total_capacitance_ff: 8 } },
    },
  })
  const { timing, power } = await read()
  expect(timing).toMatchObject({
    stepId: '42_sta_ecc',
    loadedCorners: executed,
    missingCorners: [missing],
    targetFrequencyMhz: 72,
    minimumFrequencyMhz: 74,
    minimumFrequencyCorner: executed[0],
    drv: { status: 'blocked', maxTransitionViolations: 439 },
    cts: {
      available: true,
      bufferNum: 760,
      targetUnmetCount: 1,
      clocks: [{ targetMet: false, sinkCount: 23 }],
    },
  })
  expect(timing?.corners[0]).toMatchObject({
    configuredRole: 'MAX',
    processCorner: 'SS',
    temperatureC: 125,
    setup: { wnsNs: 0.311, frequencyMhz: 74 },
    hold: { wnsNs: 0.481 },
    pathGroups: [{ name: 'core_clk', hold: null }],
  })
  expect(timing?.pathsByCorner[executed[1]]).toEqual([])
  const paths = timing!.pathsByCorner[executed[0]]
  expect(paths).toHaveLength(100)
  expect(paths[0]).toMatchObject({
    pathId: 'worst',
    clockSkewNs: -0.25,
    cpprNs: 0.1,
    logicDepth: 5,
    cellDelayNs: 9,
    netDelayNs: 10,
  })
  expect(paths[0].cellDelayPct).toBeCloseTo(900 / 19)
  expect(paths[0].netDelayPct).toBeCloseTo(1000 / 19)
  expect(paths[0].topSlowStages.map((s) => s.index)).toEqual([5, 4, 3, 2, 1])
  expect(paths.at(-1)).toMatchObject({
    slackNs: 98,
    netDelayPct: null,
    clockSkewNs: null,
  })
  expect(power?.rcx.corners.map((c) => c.usedBySta)).toEqual([
    true,
    false,
    true,
    false,
    true,
    true,
    false,
  ])
  expect(power?.rcx.corners[0].couplingRatioPct).toBe(25)
  const onlyPower = await read('power')
  expect(onlyPower.timing).toBeUndefined()
  expect(onlyPower.power).toEqual(power)
})

it('converts placement DBU once, preserves routed microns, iDB subsets and the overflow bin', async (ctx) => {
  const { put, read } = await fixture(ctx)
  await put('05_placement_placeopt/feature/placement.db.json', {
    'Design Layout': { design_dbu: 1000 },
  })
  await put('05_placement_placeopt/feature/placement.map.json', {
    Wirelength: { HPWL: 3463477784, FLUTE: 4153567628, GRWL: 4150125000 },
  })
  await put('06_cts_placeopt/feature/cts.map.json', {
    Congestion: { overflow: { total: { horizontal: 2, vertical: 5 } } },
  })
  await put('07_routing_placeopt/feature/routing.db.json', {
    'Design Layout': {
      design_dbu: 2000,
      core_usage: 0.3,
      core_area: 1000,
      die_usage: 0.21,
      std_cell_utilization: 1.25,
      core_physical_occupancy: 0.5,
      die_physical_occupancy: 0.375,
    },
    Instances: {
      logic: { num: 90, area: 800 },
      clock: { num: 15, area_ratio: 0.2 },
      macros: { num: 10, area: 100 },
    },
    Nets: { wire_len: 4499961.075, wire_len_clock: 158307.437, num_via: 750781 },
    Pins: {
      max_fanout: 32,
      pin_distribution: [{ pin_num: '> 32', net_num: 635, net_ratio: 0.006 }],
    },
    Layers: {
      routing_layers: [{ layer_name: 'MET2', wire_len: 1525133.678, wire_ratio: 0.34 }],
      cut_layers: [{ layer_name: 'VIA1', via_num: 405056 }],
    },
  })
  await put('07_routing_placeopt/feature/routing.step.json', {
    routing: {
      VR: { total_wire_length: 4499961 },
      DR: [
        {
          iter: 1,
          total_wire_length: 4449409.705,
          total_patch_num: 149581,
          total_via_num: 831815,
          total_violation_num: 856,
        },
      ],
    },
  })
  const { physical } = await read('physical')
  expect(physical).toMatchObject({
    available: true,
    sourceStepId: '07_routing_placeopt',
    area: {
      logicCount: 90,
      clockSubsetCount: 15,
      clockSubsetAreaPctOfTotal: 20,
      coreUtilizationPct: 30,
      dieUtilizationPct: 21,
      effectiveStdCellUtilizationPct: 125,
      corePhysicalOccupancyPct: 50,
      diePhysicalOccupancyPct: 37.5,
      macroAreaPctOfCore: 10,
    },
    fanout: { distribution: [{ pinCount: 33, netCount: 635, netRatioPct: 0.6 }] },
    wirelength: {
      placementHpwlUm: 3463477.784,
      routedTotalUm: 4499961.075,
      placementFluteUm: 4153567.628,
      placementGrwlUm: 4150125,
    },
    routingLayers: [{ layerName: 'MET2', wireLenUm: 1525133.678, wireRatioPct: 34 }],
    cutLayers: [{ layerName: 'VIA1', viaNum: 405056 }],
    drConvergence: [
      {
        iter: 1,
        violations: 856,
        wireLengthUm: 4449409.705,
        viaCount: 831815,
        patchCount: 149581,
      },
    ],
  })
  expect(physical?.wirelength.detourRatio).toBeCloseTo(4499961.075 / 3463477.784, 12)
  expect(physical?.congestionByStep.map((row) => row.stepId)).toEqual([
    'placement',
    'cts',
  ])
  expect(physical?.congestionByStep[1].vhRatio).toBe(2.5)
})

it('honors recorded directories and skips a stale routing database while routing runs', async (ctx) => {
  const { put, read } = await fixture(ctx)
  await put('home/flow.json', {
    steps: [
      { name: 'routing', directory: '12_routing_ecc', state: 'Running' },
      { name: 'cts', directory: 'custom_cts', state: 'Success' },
    ],
  })
  await put('12_routing_ecc/feature/routing.db.json', { Nets: { wire_len: 456 } })
  await put('custom_cts/feature/cts.db.json', {
    Nets: { wire_len: 42 },
    'Design Layout': { die_area: 100 },
  })
  await put('place_dreamplace/feature/place.map.json', { Wirelength: { HPWL: 9000 } })
  const { physical } = await read('physical')
  expect(physical).toMatchObject({
    sourceStepId: 'custom_cts',
    area: { dieAreaUm2: 100 },
    wirelength: { placementHpwlUm: null, routedTotalUm: null, detourRatio: null },
  })
})

it('limits timing artifacts to published corners, including an empty publication', async (ctx) => {
  const { put, read } = await fixture(ctx)
  const current = 'TT_25/TYPICAL'
  const stale = 'FF_m40/Cbest'
  await put('sta_ecc/feature/sta.step.json', {
    sta: { loaded_corners: [current, stale] },
  })
  for (const corners of [[current], []]) {
    await put('sta_ecc/feature/sta_published_corners.json', {
      schema_version: 1,
      corners,
    })
    expect((await read('timing')).timing?.loadedCorners).toEqual(corners)
  }
})

it('uses the legacy STA timing index only when the step lacks coverage', async (ctx) => {
  const { put, read } = await fixture(ctx)
  await put('sta_ecc/analysis/sta_timing_issues.json', {
    source_files: [
      'feature/TT_25/TYPICAL/timing_paths.json',
      'feature/../outside/timing_paths.json',
    ],
    missing_corners: ['FF_m40/Cbest'],
  })
  await put('sta_ecc/feature/TT_25/TYPICAL/qor_summary.json', {
    summary: { hold: { wns: 0.02 } },
  })
  expect((await read('timing')).timing).toMatchObject({
    available: true,
    loadedCorners: ['TT_25/TYPICAL'],
    missingCorners: ['FF_m40/Cbest'],
    corners: [{ hold: { wnsNs: 0.02 } }],
  })
  await put('sta_ecc/feature/sta.step.json', { sta: { loaded_corners: [] } })
  expect((await read('timing')).timing?.loadedCorners).toEqual([])
})

it('keeps completed routing iterations and VR values when only the placement DB is present', async (ctx) => {
  const { put, read } = await fixture(ctx)
  await put('routing_ecc/feature/routing.step.json', {
    run: { state: 'Success' },
    routing: {
      VR: { total_wire_length: 23 },
      DR: [{ iter: 1, total_wire_length: 22, total_violation_num: 4 }],
    },
  })
  await put('placement_dreamplace/feature/placement.db.json', {
    'Design Layout': { design_dbu: 2000 },
    Nets: { wire_len: 0 },
  })
  await put('placement_dreamplace/feature/placement.map.json', {
    Wirelength: { HPWL: 20000 },
  })
  expect((await read('physical')).physical).toMatchObject({
    sourceStepId: 'placement_dreamplace',
    wirelength: { placementHpwlUm: 10, routedTotalUm: 23, detourRatio: 2.3 },
    drConvergence: [{ iter: 1, wireLengthUm: 22, violations: 4 }],
  })
})

it('keeps filler and routed evidence separate and rejects ambiguous placement units', async (ctx) => {
  const { put, read } = await fixture(ctx)
  await put('placement_dreamplace/feature/placement.map.json', {
    Wirelength: { HPWL: 20000 },
  })
  await put('routing_ecc/feature/routing.db.json', {
    'Design Layout': { design_dbu: 1000, core_usage: 0.4 },
    Nets: { wire_len: 90 },
  })
  await put('routing_ecc/feature/routing.step.json', {
    routing: {
      committed_dr_iter: 5,
      DR: [{ iter: 5, total_violation_num: 7 }, { total_violation_num: 0 }, { iter: 6 }],
    },
  })
  await put('filler_ecc/feature/filler.db.json', {
    'Design Layout': { core_physical_occupancy: 1 },
  })
  expect((await read('physical')).physical).toMatchObject({
    wirelength: { placementHpwlUm: null, routedTotalUm: 90 },
    fillerSnapshot: { area: { corePhysicalOccupancyPct: 100 } },
    committedDrIteration: 5,
    drConvergence: [
      { iter: 5, violations: 7 },
      { iter: 6, violations: null },
    ],
  })
  await put('placement_dreamplace/feature/placement.map.json', {
    Wirelength: { HPWL: 20000, unit: 'dbu', dbu_per_micron: 2000 },
  })
  expect((await read('physical')).physical?.wirelength.placementHpwlUm).toBe(10)
  await put('placement_dreamplace/feature/placement.db.json', {
    'Design Layout': { design_dbu: 1000 },
  })
  expect((await read('physical')).physical?.wirelength.placementHpwlUm).toBeNull()
  await put('placement_dreamplace/feature/placement.map.json', {
    Wirelength: { unit: 'um', HPWL: 12 },
  })
  expect((await read('physical')).physical?.wirelength.placementHpwlUm).toBe(12)
})

it('does not turn skipped routing stages and unknown layer counts into clean zeros', async (ctx) => {
  const { put, read } = await fixture(ctx)
  await put('routing_ecc/feature/routing.step.json', {
    routing: {
      stage_measured: { DR: false, VR: false },
      DR: [{ iter: 1 }],
      VR: { total_wire_length: 0 },
    },
  })
  expect((await read('physical')).physical?.available).toBe(false)
  await put('routing_ecc/feature/routing.db.json', {
    Layers: {
      cut_layers: [{ layer_name: 'V1' }],
      routing_layers: [{ layer_name: 'M1' }],
    },
  })
  expect((await read('physical')).physical).toMatchObject({
    cutLayers: [{ viaNum: null, viaRatioPct: null }],
    routingLayers: [{ wireLenUm: null, patchNum: null }],
  })
})

it('detects PlaceOpt CTS from placeopt feature facts, cts.db.json, qor_metrics.json, and geometry manifest', async (ctx) => {
  const { put, read } = await fixture(ctx)
  await put('home/flow.json', {
    steps: [
      { name: 'cts', tool: 'placeopt', directory: '06_cts_placeopt', state: 'Success' },
    ],
  })
  await put('06_cts_placeopt/feature/cts.step.json', {
    run: { state: 'Success' },
    placeopt: {
      placeopt_setup_wns_ns: -0.05,
      placeopt_setup_tns_ns: -0.18,
      placeopt_hold_wns_ns: 0.04,
      placeopt_hold_tns_ns: 0,
    },
  })
  await put('06_cts_placeopt/feature/cts.db.json', {
    'Design Layout': { design_dbu: 1000 },
    Instances: { clock: { num: 42, area: 185.5 } },
    Nets: { num_clock: 1, wire_len_clock: 1245.5 },
  })
  await put('06_cts_placeopt/analysis/qor_metrics.json', {
    metrics: [
      { id: 'cts_worst_optimized_skew_ns', value: 0.03 },
      { id: 'cts_worst_max_insertion_latency_ns', value: 0.25 },
    ],
  })

  expect((await read('timing')).timing?.cts).toMatchObject({
    available: true,
    layoutAvailable: false,
    clockCellCount: 42,
    clockCellArea: 185.5,
    totalClockWirelength: 1245.5,
    setupWnsNs: -0.05,
    setupTnsNs: -0.18,
    holdWnsNs: 0.04,
    holdTnsNs: 0,
    worstSkewNs: 0.03,
    worstLatencyNs: 0.25,
    clocks: [],
  })

  // Unstarted or failed CTS does not expose stale PlaceOpt CTS artifacts.
  await put('home/flow.json', {
    steps: [
      { name: 'cts', tool: 'placeopt', directory: '06_cts_placeopt', state: 'Unstart' },
    ],
  })
  expect((await read('timing')).timing?.cts).toMatchObject({
    available: false,
    layoutAvailable: false,
  })
})

it('marks PlaceOpt CTS layoutAvailable using Chip Viewer materialization rules', async (ctx) => {
  const { put, read } = await fixture(ctx)
  await put('home/parameters.json', { Design: 'gcd', 'Top module': 'gcd', PDK: 'ics55' })
  await put('home/flow.json', {
    steps: [
      { name: 'cts', tool: 'placeopt', directory: '06_cts_placeopt', state: 'Success' },
    ],
  })
  // Non-canonical top-level output/geometry.manifest, unrelated DEF, uncompressed DEF
  // without a headless marker, and pre_edit DEF are all unavailable for Chip Viewer.
  await put('06_cts_placeopt/output/geometry.manifest', 'schema_version=2\n')
  await put('06_cts_placeopt/output/old.def.gz', 'DEF')
  await put('06_cts_placeopt/output/gcd_cts.def', 'DEF')
  await put('06_cts_placeopt/output/gcd_cts.pre_edit.def.gz', 'DEF')
  expect((await read('timing')).timing?.cts).toMatchObject({
    available: false,
    layoutAvailable: false,
  })

  // Declared compressed DEF matches workspaceResourceService & canMaterialize.
  await put('06_cts_placeopt/output/gcd_cts.def.gz', 'DEF')
  expect((await read('timing')).timing?.cts).toMatchObject({
    available: true,
    layoutAvailable: true,
  })

  // An unready headless marker owns the attempt and blocks fallback to the declared DEF.
  await put('06_cts_placeopt/output/geometry/headless.json', {
    mode: 'headless',
    schema_version: 2,
    ready: false,
    step: 'cts',
    attempt_id: 'a1',
    sidecars_dir: 'geometry_sidecars/a1',
    def: 'gcd_cts.def',
  })
  expect((await read('timing')).timing?.cts).toMatchObject({
    available: false,
    layoutAvailable: false,
  })

  // A valid ready headless marker enables materialization on its referenced DEF.
  await put('06_cts_placeopt/output/geometry/headless.json', {
    mode: 'headless',
    schema_version: 2,
    ready: true,
    step: 'cts',
    attempt_id: 'a1',
    sidecars_dir: 'geometry_sidecars/a1',
    def: 'gcd_cts.def',
  })
  expect((await read('timing')).timing?.cts).toMatchObject({
    available: true,
    layoutAvailable: true,
  })

  // A truncated/incomplete canonical geometry.manifest fails production validation
  // and disables Open CTS rather than falling back to materialization.
  await put('06_cts_placeopt/output/geometry/geometry.manifest', 'schema_version=2\n')
  expect((await read('timing')).timing?.cts).toMatchObject({
    available: false,
    layoutAvailable: false,
  })

  // A schema v2 manifest missing required sidecars also stays unavailable.
  const requiredFiles = [
    'meta',
    'shapes',
    'owners',
    'payload',
    'names',
    'name_index',
    'sidmap',
    'masters_geom',
    'masters_rects',
    'vias_geom',
    'vias_rects',
    'instances',
    'via_instances',
    'grids',
    'wires',
  ] as const
  const v2Manifest = [
    'schema_version=2',
    'shape_count=1',
    'owner_count=1',
    'payload_size=0',
    'instance_count=0',
    'via_instance_count=0',
    'master_geom_count=0',
    'via_geom_count=0',
    'wire_count=0',
    ...requiredFiles.map((key) => `${key}=${key}.bin`),
  ].join('\n')
  await put('06_cts_placeopt/output/geometry/geometry.manifest', v2Manifest + '\n')
  for (const key of requiredFiles.slice(0, -1)) {
    await put(`06_cts_placeopt/output/geometry/${key}.bin`, 'ok')
  }
  expect((await read('timing')).timing?.cts).toMatchObject({
    available: false,
    layoutAvailable: false,
  })

  // Completing every required sidecar makes the geometry snapshot valid.
  await put('06_cts_placeopt/output/geometry/wires.bin', 'ok')
  expect((await read('timing')).timing?.cts).toMatchObject({
    available: true,
    layoutAvailable: true,
  })
})

it('gates CTS layoutAvailable on ledger resolution and reconciles digest-matching state.json', async (ctx) => {
  // 1. Filesystem-fallback CTS outside flow.json exposes metrics, not Open CTS.
  const { put, read } = await fixture(ctx)
  await put('home/flow.json', {
    steps: [
      {
        name: 'placement',
        tool: 'placeopt',
        directory: '05_placement_placeopt',
        state: 'Success',
      },
    ],
  })
  await put('06_cts_placeopt/feature/cts.step.json', {
    placeopt: { placeopt_setup_wns_ns: -0.15 },
  })
  const requiredFiles = [
    'meta',
    'shapes',
    'owners',
    'payload',
    'names',
    'name_index',
    'sidmap',
    'masters_geom',
    'masters_rects',
    'vias_geom',
    'vias_rects',
    'instances',
    'via_instances',
    'grids',
    'wires',
  ] as const
  const v2Manifest = [
    'schema_version=2',
    'shape_count=1',
    'owner_count=1',
    'payload_size=0',
    'instance_count=0',
    'via_instance_count=0',
    'master_geom_count=0',
    'via_geom_count=0',
    'wire_count=0',
    ...requiredFiles.map((key) => `${key}=${key}.bin`),
  ].join('\n')
  await put('06_cts_placeopt/output/geometry/geometry.manifest', v2Manifest + '\n')
  for (const key of requiredFiles) {
    await put(`06_cts_placeopt/output/geometry/${key}.bin`, 'ok')
  }
  expect((await read('timing')).timing?.cts).toMatchObject({
    available: true,
    layoutAvailable: false,
    setupWnsNs: -0.15,
  })

  // 2. Digest-matching flow.json with old Success + Incomplete state.json excludes CTS
  // (digest matches Python results_digest with float 128.0 preserved).
  const flowRaw =
    '{"schema_version":3,"step_results_digest":"sha256:9284f696243aeea5195d2f18f3ef1ed1dad3917a67088d7ecf2caff8a9ae3d57","steps":[{"name":"cts","tool":"placeopt","directory":"06_cts_placeopt","state":"Success","peak memory (mb)":128.0,"info":{"execution":{"run_id":"r2"},"other":"ignored"}}]}'
  await put('home/flow.json', flowRaw)
  await put('06_cts_placeopt/state.json', {
    schema_version: 1,
    step: 'cts',
    tool: 'placeopt',
    state: 'Incomplete',
  })
  expect((await read('timing')).timing?.cts).toMatchObject({
    available: false,
    layoutAvailable: false,
  })

  // 3. Externally edited flow.json (digest mismatch) ignores state.json and keeps Success.
  await put(
    'home/flow.json',
    flowRaw.replace(
      'sha256:9284f696243aeea5195d2f18f3ef1ed1dad3917a67088d7ecf2caff8a9ae3d57',
      'sha256:0000',
    ),
  )
  expect((await read('timing')).timing?.cts).toMatchObject({
    available: true,
    layoutAvailable: true,
  })

  // 4. Equivalent Python float spellings (128.00 / 1.28e2) match the same digest,
  // and schema-3 CTS records missing `directory` cannot claim layoutAvailable.
  await put(
    'home/flow.json',
    '{"schema_version":3,"step_results_digest":"sha256:9284f696243aeea5195d2f18f3ef1ed1dad3917a67088d7ecf2caff8a9ae3d57","steps":[{"name":"cts","tool":"placeopt","directory":"06_cts_placeopt","state":"Success","peak memory (mb)":1.28e2,"info":{"execution":{"run_id":"r2"},"other":"ignored"}}]}',
  )
  expect((await read('timing')).timing?.cts).toMatchObject({
    available: false,
    layoutAvailable: false,
  })

  await put('home/flow.json', {
    schema_version: 3,
    steps: [{ name: 'cts', tool: 'placeopt', state: 'Success' }],
  })
  expect((await read('timing')).timing?.cts).toMatchObject({
    available: true,
    layoutAvailable: false,
  })

  // Invalid directory names rejected by isWorkspaceStepDirectory (e.g. trailing dot)
  // and legacy records whose inferred dir differs from the discovered dir stay disabled.
  await put('home/flow.json', {
    schema_version: 3,
    steps: [
      {
        name: 'cts',
        tool: 'placeopt',
        directory: '06_cts_placeopt.',
        state: 'Success',
      },
    ],
  })
  expect((await read('timing')).timing?.cts).toMatchObject({
    available: false,
    layoutAvailable: false,
  })

  await put('home/flow.json', {
    schema_version: 2,
    steps: [{ name: 'cts', tool: 'ecc', state: 'Success' }],
  })
  expect((await read('timing')).timing?.cts).toMatchObject({
    available: true,
    layoutAvailable: false,
  })

  // A schema-3 record whose tool does not expose layout resources stays disabled.
  await put('home/flow.json', {
    schema_version: 3,
    steps: [
      {
        name: 'cts',
        tool: 'unknown',
        directory: '06_cts_placeopt',
        state: 'Success',
      },
    ],
  })
  expect((await read('timing')).timing?.cts).toMatchObject({
    available: true,
    layoutAvailable: false,
  })

  // 5. Reconciled Incomplete STA state suppresses stale STA timing enrichment.
  const staFlow =
    '{"schema_version":3,"step_results_digest":"sha256:4e179857df5ee9a4cc48ef83d186112560ed4ef8f1e1e082c4efb5e7c0bb32b5","steps":[{"name":"routing","tool":"placeopt","directory":"07_routing_placeopt","state":"Success","peak memory (mb)":256.5},{"name":"sta","tool":"ecc","directory":"14_sta_ecc","state":"Success","info":{"execution":{"run_id":"r1"}}}]}'
  await put('home/flow.json', staFlow)
  await put('14_sta_ecc/feature/sta.step.json', {
    sta: {
      loaded_corners: ['tt_25/nom'],
      signoff_metrics: {
        setup: { worst_wns_ns: 1.2 },
        corners: [{ sta_corner: 'tt_25/nom', availability: 'available' }],
      },
    },
  })
  await put('14_sta_ecc/feature/tt_25/nom/qor_summary.json', {
    summary: { setup: { wns: 1.2, tns: 0, nvp: 0 } },
  })
  await put('14_sta_ecc/state.json', {
    schema_version: 1,
    step: 'sta',
    tool: 'ecc',
    state: 'Incomplete',
  })
  expect((await read('timing')).timing).toMatchObject({
    available: false,
    corners: [],
  })
})
