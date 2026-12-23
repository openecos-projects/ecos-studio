import { expect, it } from 'vitest'
import type { ReadSection, WorkspaceFlowSummary } from '@ecos-studio/shared'
import { fixture } from './fixture'
import { enrichLecResources } from './engineeringAnalysisService'

it('prefers the LEC runner result and projects its resource metrics into Step Resources', async (ctx) => {
  const { put, read, workspacePath } = await fixture(ctx)
  const dir = '16_post_route_lec_kepler_formal/'
  await put(dir + 'feature/post_route_lec.step.json', {
    run: { state: 'Success', runtime_seconds: 9.25, peak_memory_mb: 500.5 },
    lec: {
      status: 'incomplete',
      proven: false,
      verdict: 'Circuits are IDENTICAL',
      sat_result: 'UNSAT',
      pi_count_gate: 300,
      golden_kind: 'netlist',
      status_message: 'interrupted',
      equiv_status_lines: ['partial result'],
    },
  })
  await put(dir + 'output/top_post_route_lec_result.json', { status: 'proven' })
  expect((await read('verification')).verification?.lec).toMatchObject({
    sourceKind: 'step_json',
    status: 'incomplete',
    proven: false,
    piCountGate: 300,
    goldenKind: 'netlist',
    reportExcerpt: ['partial result'],
  })
  const flow: ReadSection<WorkspaceFlowSummary> = {
    status: 'ready',
    issues: [],
    data: {
      steps: [
        {
          stepId: 'post_route_lec',
          name: 'post_route_lec',
          state: 'succeeded',
          order: 16,
          runtimeSeconds: 9,
        },
      ],
    },
  }
  await enrichLecResources(workspacePath, flow)
  expect(flow.data.steps[0]).toMatchObject({ runtimeSeconds: 9.25, peakMemoryMb: 500.5 })
})

it('combines legacy Kepler result, status reports and miter facts without inferring proof from logs', async (ctx) => {
  const { put, read } = await fixture(ctx)
  const dir = '17_post_route_lec_kepler_formal/'
  await put(dir + 'report/equiv_status.rpt', '[info] Circuits are IDENTICAL\n')
  await put(
    dir + 'report/run_lec_status.rpt',
    'kepler-formal LEC completed with proven equivalence.\n',
  )
  await put(
    dir + 'report/miter_log.txt',
    [
      'size of PIs in circuit 0: 15994',
      'size of PIs in circuit 1: 15994',
      'size of POs in circuit 0: 45608',
      'size of POs in circuit 1: 45608',
      'size of common inputs: 15994',
      'size of diff1 outputs: 0',
      'SAT solver finished: UNSAT',
    ]
      .map((line) => '[info] ' + line)
      .join('\n'),
  )
  expect((await read('verification')).verification?.lec.proven).toBe(false)
  await put(dir + 'output/chip_post_route_lec_result.json', {
    status: 'proven',
    golden_verilog: 'gold.v',
    gate_verilog: 'gate.v',
  })
  expect((await read('verification')).verification?.lec).toMatchObject({
    sourceKind: 'legacy_report',
    status: 'proven',
    proven: true,
    satResult: 'UNSAT',
    verdict: 'Circuits are IDENTICAL',
    goldenVerilog: 'gold.v',
    gateVerilog: 'gate.v',
    piCountGolden: 15994,
    piCountGate: 15994,
    poCountGate: 45608,
    poCountGolden: 45608,
    commonInputs: 15994,
    diff1Outputs: 0,
    statusMessage: 'kepler-formal LEC completed with proven equivalence.',
    reportExcerpt: ['[info] Circuits are IDENTICAL'],
  })
})

it('preserves counts above the preview limit, layer names and coordinate units', async (ctx) => {
  const { put, read } = await fixture(ctx)
  for (const name of ['drc', 'lvs'])
    await put(name + '_ecc/feature/' + name + '.db.json', {
      'Design Layout': { design_dbu: 1000 },
    })
  const list = Array.from({ length: 102 }, () => ({
    llx: 100,
    lly: 200,
    urx: 300,
    ury: 400,
    net: ['clk'],
    inst: ['u0'],
  }))
  await put('drc_ecc/feature/drc.step.json', {
    run: { state: 'Success' },
    drc: {
      number: 105,
      distribution: {
        Spacing: { layers: { MET1: { number: 102, list }, MET2: { number: 3 } } },
      },
    },
  })
  await put('lvs_ecc/feature/lvs.step.json', {
    violation_count: 1,
    violation_summary: { Open: 1 },
    non_routing_supply_summary: { total: 23, by_pin: { VNW: 23 } },
    violations: [
      { type: 'Open', net: 'clk', terminals: ['A', 'B'], bbox: [1000, 2000, 3000, 4000] },
    ],
    entity: [{ entity: 'Net', netlist: 10, def: 9, difference: 1 }],
    connectivity: [
      { connectivity: 'Routing', total: 10, connected: { count: 9, percentage: 90 } },
    ],
  })
  await put('antenna_check_ecc/feature/antenna_check.step.json', {
    antenna_check: { signal_net_count: 50, violation_count: 1 },
    distribution: { PAR: { layers: { MET1: { number: 1 } } } },
    violations: [
      {
        type: 'PAR',
        layer: 'MET1',
        threshold: 7,
        ratio: 9,
        location: { lx: 1, ly: 2, hx: 3, hy: 4 },
      },
    ],
  })
  const result = (await read('verification')).verification!
  expect(result.drc).toMatchObject({
    totalViolations: 105,
    violationsTruncated: true,
    matrix: { Spacing: { MET1: 102, MET2: 3 } },
    runState: 'Success',
  })
  expect(result.drc.violations).toHaveLength(100)
  expect(result.drc.violations[0]).toMatchObject({
    bboxUm: [0.1, 0.2, 0.3, 0.4],
    nets: ['clk'],
    insts: ['u0'],
  })
  expect(result.lvs).toMatchObject({
    nonRoutingSupplyByPin: { VNW: 23 },
    entities: [{ difference: 1 }],
    connectivity: [{ connectedPct: 90 }],
    violations: [{ bboxUm: [1, 2, 3, 4], detail: 'A, B' }],
  })
  expect(result.antenna).toMatchObject({
    distribution: { PAR: 1 },
    violations: [{ rule: 'PAR', limit: 7, bboxUm: [1, 2, 3, 4] }],
  })
})

it('keeps missing and conflicting checks unknown, including empty previews', async (ctx) => {
  const { put, read } = await fixture(ctx)
  await put('lvs_ecc/feature/lvs.step.json', {
    violation_count: 0,
    violations: [],
    violation_summary: { Open: 2 },
  })
  await put('drc_ecc/feature/drc.step.json', { drc: { distribution: {} } })
  await put('antenna_check_ecc/feature/antenna_check.step.json', {
    antenna_check: { signal_net_count: 4 },
    violations: [],
  })
  const result = (await read('verification')).verification!
  expect(result.lvs.violationCount).toBeNull()
  expect(result.drc.totalViolations).toBeNull()
  expect(result.antenna.violationCount).toBeNull()
})

it('checks exact gate metrics without turning a bounded LVS preview into the total', async (ctx) => {
  const { put, read } = await fixture(ctx)
  const step = {
    violations: Array.from({ length: 100 }, () => ({ type: 'RoutingShort' })),
    violations_truncated: true,
  }
  const file = 'lvs_ecc/feature/lvs.step.json'
  const summary = 'lvs_ecc/analysis/qor_summary.json'
  const gate = {
    step: 'lvs',
    analysis_status: 'valid',
    gates: [{ metrics: [{ id: 'lvs_count', actual: 5757 }] }],
  }
  const lvs = async () => (await read('verification')).verification!.lvs
  await put(file, step)
  expect((await lvs()).violationCount).toBeNull()
  await put(summary, { ...gate, step: 'drc' })
  expect((await lvs()).violationCount).toBeNull()
  await put(summary, gate)
  expect(await lvs()).toMatchObject({ violationCount: 5757, violationsTruncated: true })
  await put(file, { ...step, violation_count: 100 })
  expect((await lvs()).violationCount).toBeNull()
  await put(file, { ...step, violation_count: 5757 })
  expect((await lvs()).violationCount).toBe(5757)
})

it('accepts an explicit clean check and rejects impossible counts', async (ctx) => {
  const { put, read } = await fixture(ctx)
  await put('drc_ecc/feature/drc.step.json', { drc: { number: 0 } })
  await put('lvs_ecc/feature/lvs.step.json', { violation_count: -1 })
  await put('antenna_check_ecc/feature/antenna_check.step.json', {
    antenna_check: { violation_count: 0.5 },
  })
  const result = (await read('verification')).verification!
  expect(result.drc.totalViolations).toBe(0)
  expect(result.lvs.violationCount).toBeNull()
  expect(result.antenna.violationCount).toBeNull()
})
