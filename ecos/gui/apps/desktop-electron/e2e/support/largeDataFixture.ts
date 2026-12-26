import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { basename, dirname, join, resolve } from 'node:path'
import type {
  EccEngineeringMetric,
  EccPersistedEngineeringSnapshot,
} from '@ecos-studio/shared'
import { readPersistedEngineeringSnapshot } from '../../electron/services/eccCli/engineeringSnapshotReader'
import { createSeededBackendWorkspace, writeJson as json } from './p0Fixtures'

function bounds(i: number) {
  const x = (i % 150) * 20
  const y = Math.floor(i / 150) * 20
  return [x, y, x + 4, y + 8]
}

function metric(
  scope: string,
  id: string,
  display_name: string,
  value: number,
  unit: string,
  category: EccEngineeringMetric['category'],
  corner: string | null = null,
): EccEngineeringMetric {
  return {
    id,
    display_name,
    value,
    unit,
    category,
    scope,
    corner,
    direction: 'trend_only',
    analysis_group: scope + '_metrics',
    rating: { gate: false, score: false, trend: true },
    project_role: 'trend',
    step_role: 'primary',
    confidence: 'high',
    source: { kind: 'feature', selector: '', path: 'feature/' + scope + '.step.json' },
  }
}

type Step = { name: string; directory: string; tool: string; state: string }
async function populate(root: string) {
  const flowPath = join(root, 'home/flow.json')
  const snapshotPath = join(root, 'home/engineering-snapshot.json')
  const flow: { steps: Step[] } = JSON.parse(await readFile(flowPath, 'utf8'))
  const snapshot: EccPersistedEngineeringSnapshot = JSON.parse(
    await readFile(snapshotPath, 'utf8'),
  )
  function stepDir(name: string) {
    const step = flow.steps.find((step) => step.name === name)
    if (!step) throw new Error('Missing ECC step ' + name)
    return step.directory
  }
  const file = (step: string, path: string) => join(root, stepDir(step), path)
  const feature = (step: string, data: unknown) =>
    json(file(step, 'feature/' + step + '.step.json'), data)
  async function indexed(
    step: string,
    kind: string,
    relative: string,
    data: unknown,
    name = basename(relative),
  ) {
    const reference = step ? join(stepDir(step), relative) : relative
    await json(join(root, reference), data)
    const artifactId =
      'artifact-' +
      createHash('sha256')
        .update(snapshot.workspaceId + '\0' + reference)
        .digest('hex')
        .slice(0, 32)
    snapshot.artifacts = snapshot.artifacts.filter((a) => a.reference !== reference)
    snapshot.artifacts.push({
      kind,
      name,
      reference,
      stepId: step,
      artifactId,
      availability: 'available',
    })
  }

  for (const step of flow.steps) {
    const resources = { runtime: '00:00:01', 'peak memory (mb)': 64 }
    Object.assign(step, resources)
    step.state = 'Success'
    const statePath = join(root, step.directory, 'state.json')
    await json(statePath, {
      schema_version: 1,
      step: step.name,
      tool: step.tool,
      ...resources,
      state: step.state,
    })
  }
  await json(flowPath, flow)
  snapshot.flow = flow
  if (snapshot.analysis) Object.assign(snapshot.analysis, { steps: flow.steps })
  for (const step of snapshot.stepOutputs?.steps ?? []) step.state = 'Success'

  const layers = ['M1', 'M2', 'VIA1', 'M3', 'NWELL', 'POLY']
  const rules = Array.from(
    { length: 30 },
    (_, i) =>
      layers[i % 6] +
      '.' +
      ['S', 'W', 'E', 'S', 'S', 'S'][i % 6] +
      '.' +
      (1 + Math.floor(i / 6)),
  )
  const drc = Array.from({ length: 15000 }, (_, i) => ({
    type: rules[i % 30],
    net: ['bus_' + i],
    shape: [...bounds(i), layers[i % 6]],
  }))
  await json(file('drc', 'feature/drc_violations.json.gz'), drc)
  const hotspots = rules.map((rule, i) => ({
    stepId: 'drc',
    kind: 'drc_rule_layer',
    severity: 'critical',
    metric_id: 'drc:' + rule + ':' + layers[i % 6],
    display_name: rule,
    value: 500,
    unit: 'count',
  }))
  await feature('drc', {
    drc: {
      number: drc.length,
      distribution: Object.fromEntries(
        rules.map((rule, i) => [rule, { layers: { [layers[i % 6]]: { number: 500 } } }]),
      ),
    },
  })
  await indexed('drc', 'qor_hotspots', 'analysis/qor_hotspots.json', {
    schema_version: 3,
    hotspots,
  })
  // Deliberately exercise the renderer-supported longer projection to cross its 25-rule page boundary.
  snapshot.hotspotPreview = {
    hotspots,
    hotspotCount: hotspots.length,
    hotspotsTruncated: false,
  }

  const categories = [
    'non_routing_supply_terminals',
    'net_mismatch',
    'pin_mismatch',
    'device_mismatch',
  ]
  const findings = Array.from({ length: 10000 }, (_, i) => ({
    type: categories[i % 4],
    net: 'lvs_net_' + i,
    instance: 'u_reg_' + i,
    shapes: [{ layer: 'M1', rect: bounds(i) }],
  }))
  const detail = 'feature/lvs_detail.json.gz'
  await json(file('lvs', detail), {
    violations: findings,
    violation_count: findings.length,
  })
  await feature('lvs', {
    entity: [],
    connectivity: [],
    violation_summary: Object.fromEntries(categories.map((type) => [type, 2500])),
    violation_count: findings.length,
    violations: findings
      .slice(0, 100)
      .map(({ type, net, instance }) => ({ type, net, instance })),
    violations_truncated: true,
    detail_artifact: detail,
  })

  const antenna = Array.from({ length: 1000 }, (_, i) => {
    const [lx, ly, hx, hy] = bounds(i)
    return {
      net: 'antenna_net_' + i,
      layer: 'M' + (1 + (i % 4)),
      instance: 'u_gate_' + i,
      pin: 'A',
      type: 'PAR',
      ratio: 125,
      threshold: 100,
      gate_area: 1,
      metal_area: 125,
      diffusion_area: 0,
      side_area: 0,
      cut_area: 0,
      location: { lx, ly, hx, hy },
    }
  })
  const antennaFile = 'feature/antenna_violations.json.gz'
  await json(file('antenna_check', antennaFile), {
    schema_version: 1,
    violation_count: antenna.length,
    violations: antenna,
  })
  await feature('antenna_check', {
    schema_version: 1,
    step: 'antenna_check',
    antenna_check: {
      violation_count: 1000,
      signal_net_count: 1800,
      pins_with_gate_area: 2400,
    },
    distribution: {
      PAR: {
        layers: Object.fromEntries(
          ['M1', 'M2', 'M3', 'M4'].map((layer) => [layer, { number: 250 }]),
        ),
      },
    },
    violations: antenna.slice(0, 100),
    violations_truncated: true,
    detail_artifact: antennaFile,
  })

  const metrics = [
    metric('drc', 'drc_count', 'DRC violations', 15000, 'count', 'clock_robustness_dfm'),
    metric('lvs', 'lvs_count', 'LVS findings', 10000, 'count', 'clock_robustness_dfm'),
    metric(
      'placement',
      'core_utilization',
      'Core utilization',
      0.64,
      'ratio',
      'area_cost',
    ),
    metric(
      'placement',
      'place_congestion_egr_overflow_max',
      'Peak overflow',
      12,
      'count',
      'routability_physical',
    ),
    metric(
      'placement',
      'place_congestion_egr_overflow_total',
      'Total overflow',
      20,
      'count',
      'routability_physical',
    ),
    metric(
      'power_analysis',
      'power_total_uw',
      'Total power',
      496,
      'µW',
      'power_integrity',
    ),
    metric(
      'emir',
      'emir_worst_ir_drop_v',
      'Worst IR drop',
      0.046,
      'V',
      'power_integrity',
    ),
  ]
  for (const [i, step] of [
    'synthesis',
    'pre_floorplan',
    'placement',
    'cts',
    'routing',
    'sta',
    'harden',
  ].entries()) {
    metrics.push(
      metric(step, 'instance_area', 'Instance area', 4000 + 25 * i, 'um2', 'area_cost'),
    )
  }
  for (const [step, count] of Object.entries({
    synthesis: 1000,
    pre_floorplan: 1020,
    macro_placement: 1020,
    post_floorplan: 1025,
    preplace: 1025,
    placement: 1030,
    diff_sizing: 1028,
    cts: 1090,
    legalization: 1090,
    timing_optimization: 1095,
    routing: 1095,
    filler: 3095,
  })) {
    metrics.push(metric(step, 'instance_count', 'Instances', count, 'count', 'area_cost'))
  }
  const grid = file(
    'placement',
    'feature/egr_congestion_map/placement_egr_union_overflow.csv',
  )
  await mkdir(dirname(grid), { recursive: true })
  await writeFile(grid, '0,0,1,0\n0,12,0,0\n0,0,7,0\n0,0,0,0\n')
  const cells = Array.from({ length: 16 }, (_, i) => {
    const row = Math.floor(i / 4),
      col = i % 4
    return [row, col, 100 * col, 100 * row, 100 * (col + 1), 100 * (row + 1)].join(',')
  })
  await writeFile(
    join(dirname(grid), 'layout.csv'),
    ['pixel_row,pixel_col,lx,ly,ux,uy', ...cells].join('\n'),
  )
  await json(file('placement', 'feature/placement.map.json'), {
    Congestion: {
      overflow: {
        max: { horizontal: 12, vertical: 0, union: 12 },
        total: { horizontal: 20, vertical: 0, union: 20 },
      },
    },
  })
  await feature('power_analysis', {
    power_summary: {
      internal_uw: 280,
      switching_uw: 200,
      leakage_uw: 16,
      dynamic_uw: 480,
      total_uw: 496,
    },
  })
  await feature('emir', {
    emir: {
      emir_ir_drop_ratio: 0.04,
      emir_vdd_worst_drop_ratio: 0.02,
      emir_vss_worst_bounce_ratio: 0.04,
    },
  })
  const ir = {
    schema: 'ecos.emir.ir.v1',
    coordinate_unit: 'dbu',
    dbu_per_micron: 1000,
    views: [
      {
        kind: 'ir',
        basis: 'final',
        unit: 'V',
        label: 'VDD · IR drop',
        summary: { net: 'VDD', nodes: 8, quantity: 'voltage_drop' },
        items: Array.from({ length: 8 }, (_, i) => ({
          label: 'VDD:' + i,
          value: 0.046 - i * 0.002,
          bboxes: [bounds(i)],
          details: {
            layer: 'M2',
            voltage_v: 1.154 + i * 0.002,
            ideal_voltage_v: 1.2,
            source: false,
          },
        })),
      },
    ],
  }
  await json(file('emir', 'output/geometry/ir/ir_drop.json'), ir)
  await indexed('emir', 'report_text', 'report/ir_drop.json', ir)
  const ctsNetlist = snapshot.stepOutputs?.steps.find(
    (step) => step.step === 'cts',
  )?.verilog
  if (!ctsNetlist) throw new Error('CTS netlist missing from ECC output index')
  // A five-level binary buffer tree with sixteen sinks on each leaf.
  const netlist = [
    'module gcd(input core_clk, input [255:0] d, output [255:0] q);',
    'wire [30:0] branch;',
    ...Array.from({ length: 31 }, (_, i) => {
      const input = i === 0 ? 'core_clk' : 'branch[' + Math.floor((i - 1) / 2) + ']'
      return `CLKBUF_X1 cts_buf_${i} (.A(${input}), .Y(branch[${i}]));`
    }),
    ...Array.from(
      { length: 256 },
      (_, i) =>
        `DFF_X1 sink_${i} (.CK(branch[${15 + Math.floor(i / 16)}]), .D(d[${i}]), .Q(q[${i}]));`,
    ),
    'endmodule',
    '',
  ].join('\n')
  await writeFile(
    join(root, ctsNetlist.path),
    ctsNetlist.path.endsWith('.gz') ? gzipSync(netlist) : netlist,
  )
  ctsNetlist.exists = true
  await feature('cts', {
    cts: {
      buffer_num: 31,
      buffer_area: 62,
      max_level_of_clock_tree: 5,
      clock_path_min_buffer: 5,
      clock_path_max_buffer: 5,
      total_clock_wirelength: 1800,
      max_clock_wirelength: 160,
      timing_quality: {
        clock_count: 1,
        worst_optimized_skew_ns: 0.025,
        worst_max_insertion_latency_ns: 0.42,
        target_unmet_count: 0,
        clocks: [
          {
            clock: 'core_clk',
            sink_count: 256,
            target_skew_ns: 0.05,
            initial_skew_ns: 0.09,
            optimized_skew_ns: 0.025,
            min_insertion_latency_ns: 0.395,
            mean_insertion_latency_ns: 0.409,
            max_insertion_latency_ns: 0.42,
            target_met: true,
          },
        ],
      },
    },
  })

  // The detail IPC contract accepts at most 256 paths in a single corner.
  const issues = []
  const sources = []
  for (const process of ['ss', 'tt', 'ff', 'sf', 'fs'])
    for (const temperature of ['25', '125'])
      for (const rc of ['RCmin', 'RCmax']) {
        const corner = process + '_' + temperature + '/' + rc
        const source = 'feature/' + corner + '/timing_paths.json'
        sources.push(source)
        const paths = Array.from({ length: 250 }, (_, i) => {
          const analysis_type = i % 2 ? 'hold' : 'setup'
          const slack_ns = (i - 100) / 1000
          const start_point = 'u_launch_' + i + '/Q'
          const end_point = 'u_capture_' + i + '/D'
          const path_group = i % 4 < 2 ? 'core_clk' : 'bus_clk'
          return {
            path_id: 'path-' + i,
            analysis_type,
            path_group,
            launch_clock: path_group,
            capture_clock: path_group,
            check_type: analysis_type,
            slack_ns,
            start_point,
            end_point,
            stages: [
              {
                pin: start_point,
                cell: 'DFF',
                arrival_ns: 0.1,
                incremental_delay_ns: 0.1,
              },
              {
                pin: end_point,
                cell: 'DFF',
                arrival_ns: 0.32,
                incremental_delay_ns: 0.22,
              },
            ],
          }
        })
        for (const { stages, ...path } of paths.filter((p) => p.slack_ns < 0.05))
          issues.push({
            ...path,
            issue_id:
              'sta_timing:' + corner + ':' + path.analysis_type + ':' + path.path_id,
            corner,
            severity: path.slack_ns < 0 ? 'critical' : 'warning',
            source_file: source,
            dominant_stages: stages,
            total_stage_count: stages.length,
            stages_truncated: false,
          })
        await indexed(
          'sta',
          'timing_paths',
          source,
          { schema_version: 1, corner, path_limit: 250, paths },
          corner + '/timing_paths.json',
        )
        const summary = {
          setup: { wns: -0.1, tns: -2.55, nvp: 50, frequency_mhz: 100 },
          hold: { wns: -0.099, tns: -2.5, nvp: 50 },
        }
        await indexed(
          'sta',
          'timing_summary',
          'feature/' + corner + '/qor_summary.json',
          { schema_version: 1, corner, summary },
          corner + '/qor_summary.json',
        )
        metrics.push(
          metric(
            'sta',
            'sta_setup_wns',
            'Setup WNS',
            summary.setup.wns,
            'ns',
            'timing',
            corner,
          ),
          metric(
            'sta',
            'sta_setup_tns',
            'Setup TNS',
            summary.setup.tns,
            'ns',
            'timing',
            corner,
          ),
        )
      }
  issues.sort((a, b) => a.slack_ns - b.slack_ns)
  await indexed('sta', 'sta_timing_issues', 'analysis/sta_timing_issues.json', {
    schema_version: 1,
    tool: 'ecc',
    step: 'sta',
    design: 'gcd',
    source_files: sources,
    missing_corners: [],
    total_issue_count: issues.length,
    issues_truncated: true,
    issues: issues.slice(0, 500),
  })
  snapshot.timingPreview = {
    issues: issues.slice(0, 5).map(({ dominant_stages: _, ...fields }) => fields),
    issueCount: issues.length,
    issuesTruncated: true,
  }
  const items = [
    {
      id: 'quality.emir.technology',
      step: 'emir',
      title: 'EMIR technology',
      state: 'pass',
      summary: 'Technology data loaded',
      category: 'quality',
      blocked: false,
    },
    {
      id: 'quality.emir.supply_coverage',
      step: 'emir',
      title: 'Supply coverage',
      state: 'warning',
      summary: 'Two floating supply terminals',
      category: 'quality',
      blocked: false,
    },
    {
      id: 'quality.drc.count',
      step: 'drc',
      title: 'Design rule closure',
      state: 'failed',
      summary: '15000 design rule violations remain',
      category: 'quality',
      blocked: true,
    },
  ]
  snapshot.checklist = { status: 'blocked', items }
  await indexed('', 'checklist', 'home/checklist.json', {
    schema_version: 3,
    kind: 'signoff_checklist',
    status: 'blocked',
    checklist: items.map((item) => ({
      ...item,
      evidence: [{ kind: 'metric', value: item.summary }],
    })),
  })
  snapshot.metrics = metrics
  snapshot.qorAssessment = { ...snapshot.qorAssessment, metrics }
  for (const scope of new Set(metrics.map((m) => m.scope))) {
    await indexed(scope, 'qor_metrics', 'analysis/qor_metrics.json', {
      schema_version: 3,
      step: scope,
      metrics: metrics.filter((m) => m.scope === scope),
    })
  }
  await json(snapshotPath, snapshot)
  await readPersistedEngineeringSnapshot(root, snapshot.workspaceId)
}

export async function createLargeDataFixture(outDir: string) {
  const workspace = await createSeededBackendWorkspace({
    outDir,
    workspaceId: 'analysis_large',
  })
  try {
    await populate(workspace.workspaceDir)
    const manifestPath = join(workspace.projectRoot, 'project.json')
    const manifest: { workspaces: { workspace_path: string; status: string }[] } =
      JSON.parse(await readFile(manifestPath, 'utf8'))
    const entry = manifest.workspaces.find(
      (entry) =>
        resolve(workspace.projectRoot, entry.workspace_path) === workspace.workspaceDir,
    )
    if (!entry) throw new Error('Completed workspace missing from project manifest')
    entry.status = 'success'
    await json(manifestPath, manifest)
    return {
      projectRoot: workspace.projectRoot,
      workspaceDir: workspace.workspaceDir,
      workspaceHandle: workspace.workspace.workspaceHandle,
      workspaceRevision: workspace.workspace.workspaceRevision ?? 1,
      designName: 'gcd',
    }
  } finally {
    await workspace.cleanup()
  }
}
