import { gzipSync } from 'node:zlib'
import { constants, accessSync, statSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { appendFile, cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type {
  EccWorkspaceCreateRequest,
  EccPersistedEngineeringSnapshot,
  EccSnapshotChecklistItem,
  EccEngineeringMetric,
} from '@ecos-studio/shared'
import { EccCliRuntimeService } from '../../electron/services/eccCli/runtimeService'
import { appDir, repoRoot } from './launch'

function firstFile(paths: string[], executable: boolean, hint: string) {
  for (const path of paths) {
    try {
      accessSync(path, executable ? constants.X_OK : constants.R_OK)
      if (statSync(path).isFile()) return resolve(path)
    } catch {
      /* Try the next installation. */
    }
  }
  throw new Error(`${hint}. Checked ${paths.join(', ')}`)
}

export function resolveEccBinary() {
  return firstFile(
    [
      process.env.ECOS_E2E_ECC_BIN_DIR,
      process.env.ECOS_ECC_BIN_DIR,
      join(repoRoot, 'ecc/.venv/bin'),
    ].flatMap((dir) => (dir ? [join(dir, 'ecc')] : [])),
    true,
    'Set ECOS_E2E_ECC_BIN_DIR to the directory containing the real ecc executable',
  )
}

export function resolvePdkRoot() {
  const map = firstFile(
    [
      process.env.ECOS_E2E_PDK_ROOT,
      process.env.CHIPCOMPILER_ICS55_PDK_ROOT,
      join(repoRoot, 'pdk/icsprout55-pdk'),
    ].flatMap((dir) => (dir ? [join(dir, 'techfile/icsprout55.layermap')] : [])),
    false,
    'Set ECOS_E2E_PDK_ROOT to the extracted ICS55 PDK',
  )
  return dirname(dirname(map))
}

export function resolveChipViewerBinary() {
  return firstFile(
    [
      ...(process.env.ECOS_CHIP_VIEWER_BIN ? [process.env.ECOS_CHIP_VIEWER_BIN] : []),
      join(
        process.env.CARGO_TARGET_DIR ?? join(repoRoot, 'ecos/chip-viewer/target'),
        'release/chip-viewer-native',
      ),
      join(appDir, 'resources/binaries/chip-viewer-native'),
    ],
    true,
    'Build chip-viewer-native in release mode',
  )
}

export function createRealEccRuntimeService(eccBinaryPath = resolveEccBinary()) {
  const service = new EccCliRuntimeService({
    envProvider: () => ({
      ...process.env,
      UV_NO_SYNC: '1',
      ELECTRON_RUN_AS_NODE: undefined,
    }),
    resolveLaunch: () => ({ command: eccBinaryPath }),
    runtimeId: 'ecos-p0-contracts',
  })
  return { service, cleanup: () => service.shutdown() }
}

const macroLef = `VERSION 5.8 ;
BUSBITCHARS "[]" ;
DIVIDERCHAR "/" ;
MACRO P0_RAM
  CLASS BLOCK ;
  ORIGIN 0 0 ;
  SIZE 4 BY 8 ;
  SYMMETRY X Y ;
END P0_RAM
END LIBRARY
`

export async function createSeededBackendWorkspace(options: {
  outDir: string
  workspaceId?: string
  service?: EccCliRuntimeService
  validate?: boolean
}) {
  const service = options.service ?? createRealEccRuntimeService().service
  await mkdir(options.outDir, { recursive: true })
  const work = await mkdtemp(join(options.outDir, 'p0-'))
  const projectRoot = join(work, 'project')
  const workspaceId = options.workspaceId ?? 'ws_baseline'
  if (!/^[a-zA-Z0-9_-]+$/.test(workspaceId)) throw new Error('Invalid workspace ID')
  const workspaceDir = join(projectRoot, workspaceId)
  try {
    const project = await service.mutateProjectManifest(projectRoot, {
      type: 'create',
      projectType: 'backend',
      name: 'GCD contract fixture',
      designName: 'gcd',
      rtlImport: { verilog: [join(repoRoot, 'ecc/docs/examples/gcd/gcd.v')] },
    })
    const sdc = join(projectRoot, 'constraints', 'design.sdc')
    await mkdir(dirname(sdc), { recursive: true })
    await writeFile(
      sdc,
      `primary_clocks = """
create_clock -name clk -period 10 [get_ports {clk}]
"""
generated_clocks = ""
clock_groups = ""
io_constraints = ""
timing_exceptions = ""
`,
    )
    const request: EccWorkspaceCreateRequest = {
      commandId: randomUUID(),
      projectMode: 'select',
      projectRoot,
      targetDirectory: workspaceDir,
      workspaceBindings: { inputs: { sdc }, pdk: { root: resolvePdkRoot() } },
      workspaceSpec: {
        design: { name: 'gcd', topModule: 'gcd', clockPort: 'clk' },
        flow: { flowId: 'rtl2gds', fromStepId: 'synthesis', throughStepId: 'harden' },
        inputs: [{ inputId: 'sdc', role: 'sdc' }],
        parameters: { 'design.frequency_mhz': 100 },
        pdk: { familyId: 'ics55' },
      },
    }
    const validation = options.validate
      ? await service.validateWorkspaceCreate(request)
      : undefined
    const workspace = await service.createWorkspace(request)
    return {
      projectRoot,
      workspaceDir,
      project,
      workspace,
      request,
      validation,
      service,
      cleanup: () => (options.service ? Promise.resolve() : service.shutdown()),
    }
  } catch (error) {
    if (!options.service) await service.shutdown()
    throw error
  }
}

export async function writeJson(path: string, data: unknown) {
  await mkdir(dirname(path), { recursive: true })
  const text = JSON.stringify(data)
  await writeFile(path, path.endsWith('.gz') ? gzipSync(text) : text)
}

interface LedgerStep {
  name: string
  directory: string
  state: string
  tool: string
}
async function ledger(workspaceDir: string): Promise<{ steps: LedgerStep[] }> {
  return JSON.parse(await readFile(join(workspaceDir, 'home/flow.json'), 'utf8'))
}

function requiredStep(steps: LedgerStep[], name: string) {
  const step = steps.find((s) => s.name === name)
  if (!step) throw new Error(`Fixture requires flow step ${name}`)
  return step
}

async function jsonFile<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8'))
}

// ECC writes the full ledger and step output index for every freshly created workspace.
type FixtureSnapshot = Omit<EccPersistedEngineeringSnapshot, 'analysis'> & {
  flow: { steps: LedgerStep[] }
  analysis: { steps: LedgerStep[] }
  stepOutputs: NonNullable<EccPersistedEngineeringSnapshot['stepOutputs']>
}

export async function applyManualMacroIncompleteState(
  workspaceDir: string,
  options: { macroCount?: number; service?: EccCliRuntimeService } = {},
) {
  const macroCount = options.macroCount ?? 2
  if (!Number.isSafeInteger(macroCount) || macroCount < 0)
    throw new Error('Expected a non-negative macro count')
  const service = options.service ?? createRealEccRuntimeService().service
  try {
    const session = await service.openWorkspace({ directory: workspaceDir })
    const current = await service.engineeringSnapshot(session)
    await service.updateWorkspaceConfiguration({
      workspaceHandle: session.workspaceHandle,
      expectedWorkspaceRevision: current.workspaceRevision,
      commandId: randomUUID(),
      configuration: {
        design: {},
        pdk: {},
        parameters: { 'macro.manual_placement': true, 'macro.placements': [] },
      },
    })
    const flow = await ledger(workspaceDir)
    const pre = requiredStep(flow.steps, 'pre_floorplan')
    const macro = requiredStep(flow.steps, 'macro_placement')
    const snapshotPath = join(workspaceDir, 'home/engineering-snapshot.json')
    const snapshot = await jsonFile<FixtureSnapshot>(snapshotPath)
    const layout = await writeStepGeometry(
      workspaceDir,
      pre,
      macroCount,
      service,
      session.workspaceHandle,
      snapshot,
    )
    const finding = {
      id: 'manual.macro.placement.required',
      title: 'Manual macro placement',
      step: macro.name,
      category: 'gate',
      owner: 'checklist',
      policy: 'block',
      state: 'failed',
      blocked: true,
      summary: 'Place macros in Chip Viewer, then rerun macro_placement.',
      evidence: [],
    }
    const checklistPath = join(workspaceDir, macro.directory, 'checklist.json')
    const gate = {
      status: 'blocked',
      blocked: true,
      failed_items: [finding.id],
      source: macro.directory + '/checklist.json',
    }
    for (const step of flow.steps) {
      if (step.name === macro.name) {
        Object.assign(step, { state: 'Incomplete', checklist_status: gate })
        break
      }
      step.state = 'Success'
    }
    for (const step of flow.steps) {
      const saved = join(workspaceDir, step.directory, 'state.json')
      await writeJson(saved, {
        ...(await jsonFile<object>(saved)),
        state: step.state,
        ...(step === macro ? { checklist_status: gate } : {}),
      })
    }
    for (const path of [checklistPath, join(workspaceDir, 'home/checklist.json')]) {
      const checklist = await jsonFile<{
        checklist: EccSnapshotChecklistItem[]
        status: string
      }>(path)
      checklist.status = 'blocked'
      checklist.checklist = checklist.checklist
        .filter((i) => i.id !== finding.id)
        .concat(finding)
      await writeJson(path, checklist)
    }
    snapshot.flow = flow
    snapshot.analysis.steps = flow.steps
    for (const output of snapshot.stepOutputs.steps)
      output.state = requiredStep(flow.steps, output.step).state
    for (const artifact of snapshot.artifacts)
      if (artifact.stepId === pre.name && artifact.kind === 'layout_geometry')
        artifact.availability = 'available'
    snapshot.checklist.items = snapshot.checklist.items
      .filter((i) => i.id !== finding.id)
      .concat(finding)
    await writeJson(join(workspaceDir, 'home/flow.json'), flow)
    await writeJson(snapshotPath, snapshot)
    const runId = randomUUID()
    const finished = Date.now() / 1000
    await writeJson(join(workspaceDir, 'log', runId + '.run.json'), {
      schema_version: 1,
      run_id: runId,
      workspace_id: session.workspaceId,
      started_at: finished - 1,
      finished_at: finished,
      runtime_id: 'ecos-p0-contracts',
      state: 'interrupted',
    })
    return { ...layout, runId }
  } finally {
    if (!options.service) await service.shutdown()
  }
}

async function writeStepGeometry(
  workspaceDir: string,
  step: LedgerStep,
  macroCount: number,
  service: EccCliRuntimeService,
  workspaceHandle: string,
  snapshot: FixtureSnapshot,
) {
  const config = join(workspaceDir, 'config')
  const lef = join(config, 'p0.lef')
  await writeFile(lef, macroLef)
  const dbPath = join(config, 'db_ecc.json')
  const db = await jsonFile<{ INPUT: { lef_paths: string[] } }>(dbPath)
  db.INPUT.lef_paths = [...new Set([...db.INPUT.lef_paths, lef])]
  await writeJson(dbPath, db)
  const instances = Array.from(
    { length: macroCount },
    (_, i) => `- u_ram_${i} P0_RAM + PLACED ( ${10000 * (i + 1)} 10000 ) N ;`,
  )
  const output = snapshot.stepOutputs.steps.find((s) => s.step === step.name)?.def
  if (!output) throw new Error(`Missing ${step.name} DEF in stepOutputs`)
  const defPath = join(workspaceDir, output.path)
  const def = [
    'VERSION 5.8 ;',
    'DIVIDERCHAR "/" ;',
    'BUSBITCHARS "[]" ;',
    'DESIGN gcd ;',
    'UNITS DISTANCE MICRONS 1000 ;',
    `DIEAREA ( 0 0 ) ( ${(macroCount + 2) * 10000} 50000 ) ;`,
    `COMPONENTS ${macroCount} ;`,
    ...instances,
    'END COMPONENTS',
    'END DESIGN',
    '',
  ].join('\n')
  await writeFile(defPath, defPath.endsWith('.gz') ? gzipSync(def) : def)
  const view = await service.defView({ workspaceHandle, defPath })
  const geometry = join(dirname(defPath), 'geometry')
  await cp(dirname(view.geometryManifestPath), geometry, { recursive: true })
  await writeJson(join(workspaceDir, step.directory, 'feature', step.name + '.db.json'), {
    Instances: { macros: { num: macroCount, area: macroCount * 32 } },
  })
  output.exists = true
  return {
    macroCount,
    defPath,
    lefPath: lef,
    manifestPath: join(geometry, 'geometry.manifest'),
  }
}

async function seedTrendMetrics(root: string, snapshot: FixtureSnapshot, offset: number) {
  const metrics = []
  for (const [index, name] of [
    'synthesis',
    'pre_floorplan',
    'placement',
    'cts',
    'routing',
  ].entries()) {
    const step = requiredStep(snapshot.flow.steps, name)
    const source = 'feature/' + name + '.db.json'
    const area = 4200 + offset + index * 25
    const sourcePath = join(root, step.directory, source)
    const existing = await jsonFile<object>(sourcePath).catch(
      (err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') throw err
        return {}
      },
    )
    await writeJson(sourcePath, { ...existing, 'Design Layout': { die_area: area } })
    const metric: EccEngineeringMetric = {
      id: 'die_area',
      display_name: 'Die area',
      value: area,
      unit: 'um2',
      category: 'area_cost',
      direction: 'lower_is_better',
      scope: name,
      corner: null,
      analysis_group: 'physical',
      rating: { gate: false, score: false, trend: true },
      project_role: name === 'routing' ? 'final' : 'trend',
      step_role: 'primary',
      confidence: 'high',
      source: { kind: 'feature', path: source, selector: '/Design Layout/die_area' },
    }
    metrics.push(metric)
    await writeJson(join(root, step.directory, 'analysis/qor_metrics.json'), {
      schema_version: 3,
      step: name,
      metrics: [metric],
    })
    const artifact = snapshot.artifacts.find(
      (a) => a.stepId === name && a.kind === 'qor_metrics',
    )
    if (artifact) artifact.availability = 'available'
  }
  snapshot.metrics = metrics
  snapshot.qorAssessment = { ...snapshot.qorAssessment, metrics }
}

async function writeClockTree(geometry: string) {
  // Reuse the native reader's real GCD CTS graph. This standalone layout has
  // different physical owners, so mark the optional owner links unassigned.
  const source = join(
    repoRoot,
    'ecos/chip-viewer/crates/chipgeom-reader/testdata/clock_tree_gcd_9t_cts',
  )
  const manifest = ['clock_tree_schema_version=1']
  for (const part of ['meta', 'nodes', 'edges', 'timing', 'strings']) {
    const name = `geometry.clock_tree.${part}.bin`
    const bytes = await readFile(join(source, name))
    if (part === 'nodes') {
      const headerSize = bytes.readUInt32LE(12)
      const recordSize = bytes.readUInt32LE(20)
      if (recordSize !== 56 || (bytes.length - headerSize) % recordSize)
        throw new Error('Unexpected native ClockNodeRecord layout')
      for (let start = headerSize; start < bytes.length; start += recordSize)
        bytes.writeUInt32LE(0xffffffff, start + 12)
    }
    await writeFile(join(geometry, name), bytes)
    manifest.push(`clock_tree_${part}=${name}`)
  }
  await appendFile(join(geometry, 'geometry.manifest'), manifest.join('\n') + '\n')
}

function rows<T>(count: number, make: (i: number) => T) {
  return Array.from({ length: count }, (_, index) => make(index))
}

async function writeTimingArtifacts(directory: string, snapshot: FixtureSnapshot) {
  const corners = [
    'MIN_m40/Cbest',
    'MIN_m40/RCbest',
    'TYP_25/TYPICAL',
    'MAX_125/Cworst',
    'MAX_125/RCworst',
  ]
  const issues = []
  const artifactPaths = []
  for (const [index, corner] of corners.entries()) {
    const feature = 'feature/' + corner
    const file = feature + '/timing_paths.json'
    const analysis = index < 2 ? 'hold' : 'setup'
    const paths = rows(1000, (i) => ({
      path_id: `${analysis}-${index}-${i}`,
      analysis_type: analysis,
      path_group: 'clk',
      start_point: `reg_${i}/Q`,
      end_point: `reg_${i + 1}/D`,
      launch_clock: 'clk',
      capture_clock: 'clk',
      check_type: analysis,
      slack_ns: -(i + 1) / 10000,
      arrival_ns: 1 + (i + 1) / 10000,
      required_ns: 1,
      cppr_ns: 0,
      launch_clock_network_delay_ns: 0.1,
      capture_clock_network_delay_ns: 0.12,
      stages: [
        {
          kind: 'cell_arc',
          pin: `reg_${i}/Q`,
          instance: `reg_${i}`,
          cell: 'DFF',
          incremental_delay_ns: 0.1,
          arrival_ns: 0.1,
          transition: 'rise',
        },
      ],
    }))
    issues.push(
      ...paths.map((path) => ({
        ...path,
        corner,
        issue_id: `sta_timing:${corner}:${path.path_id}`,
        severity: 'critical',
        clock_network_delay_delta_ns: 0.02,
        source_file: file,
      })),
    )
    await writeJson(join(directory, file), {
      schema_version: 1,
      corner,
      path_limit: paths.length,
      paths,
    })
    const summaryFile = feature + '/qor_summary.json'
    await writeJson(join(directory, summaryFile), {
      schema_version: 1,
      corner,
      summary: { [analysis]: { wns: -0.1, tns: -50.05 } },
    })
    artifactPaths.push({
      corner,
      report_dir: 'report/' + corner,
      feature_dir: feature,
      qor_summary_file: summaryFile,
      timing_paths_file: file,
    })
    for (const [kind, path] of [
      ['timing_paths', file],
      ['timing_summary', summaryFile],
    ]) {
      const reference = join(basename(directory), path)
      const digest = createHash('sha256')
        .update(snapshot.workspaceId + '\0' + reference)
        .digest('hex')
        .slice(0, 32)
      snapshot.artifacts = snapshot.artifacts.filter((a) => a.reference !== reference)
      snapshot.artifacts.push({
        artifactId: 'artifact-' + digest,
        kind,
        stepId: 'sta',
        reference,
        name: basename(path),
        availability: 'available',
      })
    }
  }
  await writeJson(join(directory, 'analysis/sta_timing_issues.json'), {
    schema_version: 1,
    near_fail_slack_ns: 0.1,
    missing_corners: [],
    total_issue_count: issues.length,
    issues_truncated: true,
    issues: issues.slice(0, 100),
    artifact_paths: artifactPaths,
  })
  snapshot.timingPreview = {
    issues: issues.slice(0, 8).map(({ stages: _stages, ...issue }) => issue),
    issueCount: issues.length,
    issuesTruncated: true,
  }
}

export async function seedLargeDataEngineeringArtifacts(workspaceDir: string) {
  const path = join(workspaceDir, 'home/engineering-snapshot.json')
  const snapshot = await jsonFile<FixtureSnapshot>(path)
  const stepDir = (name: string) =>
    join(workspaceDir, requiredStep(snapshot.flow.steps, name).directory)
  const { service, cleanup } = createRealEccRuntimeService()
  try {
    const session = await service.openWorkspace({ directory: workspaceDir })
    const cts = requiredStep(snapshot.flow.steps, 'cts')
    const layout = await writeStepGeometry(
      workspaceDir,
      cts,
      2,
      service,
      session.workspaceHandle,
      snapshot,
    )
    const geometry = dirname(layout.manifestPath)
    for (const name of ['drc', 'lvs', 'antenna_check', 'sta', 'emir', 'placement']) {
      await cp(geometry, join(stepDir(name), 'output/geometry'), { recursive: true })
    }
    await writeClockTree(geometry)
  } finally {
    await cleanup()
  }

  const drc = stepDir('drc')
  const rules = ['MetalShort', 'Spacing', 'MinArea']
  const layers = ['MET1', 'MET2']
  const distribution = Object.fromEntries(
    rules.map((rule, r) => [
      rule,
      {
        number: 5000,
        layers: Object.fromEntries(
          layers.map((layer, l) => [
            layer,
            {
              number: 2500,
              list: rows(2500, (i) => {
                const llx = (i % 50) * 500 + r * 20
                const lly = Math.floor(i / 50) * 500 + l * 20
                return { llx, lly, urx: llx + 100, ury: lly + 80 }
              }),
            },
          ]),
        ),
      },
    ]),
  )
  const drcData = { drc: { number: 15000, distribution } }
  await writeJson(join(drc, 'feature/drc.step.json'), drcData)
  await writeJson(join(drc, 'output/geometry/drc.json'), drcData)
  await appendFile(join(drc, 'output/geometry/geometry.manifest'), 'drc=drc.json\n')
  await writeFile(
    join(drc, 'analysis/drc_statis.csv'),
    [
      'Type,MET1,MET2,total',
      ...rules.map((rule) => rule + ',2500,2500,5000'),
      'total,7500,7500,15000',
      '',
    ].join('\n'),
  )
  const details = rules.flatMap((rule, r) =>
    layers.flatMap((layer) =>
      distribution[rule].layers[layer].list.map(({ llx, lly, urx, ury }, i) => ({
        type: rule,
        net: ['net_' + r + '_' + i],
        shape: [llx, lly, urx, ury, layer],
      })),
    ),
  )
  await writeJson(join(drc, 'feature/drc_violations.json.gz'), details)
  const violations = rows(10000, (i) => ({
    type: i % 2 ? 'SignalOpen' : 'PowerOpenVDD',
    net: i % 2 ? 'net_' + i : 'VDD',
    components: [i],
    terminals: [`u_${i}/${i % 2 ? 'A' : 'VDD'}`],
    shapes: [{ rect: [i, 100, i + 10, 110] }],
  }))
  const detailArtifact = 'feature/lvs_detail.json.gz'
  await writeJson(join(stepDir('lvs'), detailArtifact), {
    violation_count: violations.length,
    violations,
  })
  await writeJson(join(stepDir('lvs'), 'feature/lvs.step.json'), {
    violation_count: violations.length,
    violation_summary: { SignalOpen: 5000, PowerOpenVDD: 5000 },
    detail_artifact: detailArtifact,
    run: { state: 'Success' },
    entity: [],
    connectivity: [
      {
        connectivity: 'Routing',
        total: 10000,
        open: { count: 5000, percentage: 50 },
        short: { count: 0, percentage: 0 },
      },
    ],
    violations: violations.slice(0, 100),
    violations_truncated: true,
  })
  await writeTimingArtifacts(stepDir('sta'), snapshot)
  await writeJson(join(stepDir('cts'), 'feature/cts.step.json'), {
    cts: {
      buffer_num: 4,
      max_level_of_clock_tree: 2,
      clock_path_max_buffer: 2,
      timing_quality: {
        availability: 'available',
        clock_count: 1,
        clocks: [
          { clock: 'clk', sink_count: 36, optimized_skew_ns: 0.35402046275733734 },
        ],
      },
    },
  })
  const antenna = rows(64, (i) => ({
    net: 'clk_' + i,
    instance: 'u_' + i,
    type: 'GateAntenna',
    layer: 'MET1',
    location: { lx: i * 10, ly: 500, hx: i * 10 + 20, hy: 530 },
  }))
  const antennaFile = 'feature/antenna_violations.json.gz'
  await writeJson(join(stepDir('antenna_check'), antennaFile), {
    schema_version: 1,
    violation_count: antenna.length,
    violations: antenna,
  })
  await writeJson(join(stepDir('antenna_check'), 'feature/antenna_check.step.json'), {
    detail_artifact: antennaFile,
    schema_version: 1,
    step: 'antenna_check',
    antenna_check: { violation_count: antenna.length },
    violations: antenna,
  })
  await writeFile(
    join(stepDir('antenna_check'), 'analysis/antenna_statis.csv'),
    'Type,MET1,total\nGateAntenna,64,64\ntotal,64,64\n',
  )
  await writeJson(join(stepDir('power_analysis'), 'feature/power_analysis.step.json'), {
    power_summary: {
      internal_uw: 120.5,
      switching_uw: 80,
      dynamic_uw: 200.5,
      leakage_uw: 3.25,
    },
  })
  const emir = stepDir('emir')
  const ir = {
    schema: 'ecos.emir.ir.v1',
    coordinate_unit: 'dbu',
    dbu_per_micron: 1000,
    geometry_manifest_sha256: createHash('sha256')
      .update(await readFile(join(emir, 'output/geometry/geometry.manifest')))
      .digest('hex'),
    views: ['VDD', 'VSS'].map((label) => ({
      label,
      kind: 'ir',
      basis: 'final',
      unit: 'V',
      items: rows(64, (i) => ({
        value: (i + 1) / 10000,
        bboxes: [[i * 100, 0, i * 100 + 50, 50]],
        details: { layer: 'MET1' },
      })),
    })),
  }
  await writeJson(join(emir, 'report/ir_drop.json'), ir)
  await writeJson(join(emir, 'output/geometry/ir/ir_drop.json'), ir)
  const placement = stepDir('placement')
  const map = join(placement, 'feature/egr_congestion_map')
  await mkdir(map, { recursive: true })
  await writeFile(
    join(map, 'layout.csv'),
    [
      'pixel_row,pixel_col,lx,ly,ux,uy',
      ...rows(256, (i) => {
        const x = i % 16,
          y = Math.floor(i / 16)
        return [y, x, 100 * x, 100 * y, 100 * x + 100, 100 * y + 100].join(',')
      }),
    ].join('\n'),
  )
  await writeFile(
    join(map, 'place_egr_union_overflow.csv'),
    rows(16, (y) => rows(16, (x) => (x * y) % 12).join(',')).join('\n'),
  )
  await writeJson(join(placement, 'feature/placement.map.json'), {
    Congestion: { overflow: { max: { union: 11 } } },
  })
  const hotspot = {
    kind: 'congestion',
    severity: 'warning',
    metric_id: 'place_rudy_utilization_max',
    display_name: 'Peak congestion',
    value: 0.95,
    unit: 'ratio',
    category: 'routability_physical',
    description: 'Peak routing demand in the placement map.',
  }
  await writeJson(join(placement, 'analysis/qor_hotspots.json'), {
    schema_version: 3,
    hotspots: [hotspot],
  })
  const drcHotspots = rules.flatMap((rule) =>
    layers.map((layer) => ({
      kind: 'drc_rule_layer',
      severity: 'critical',
      metric_id: `drc:${rule}:${layer}`,
      display_name: rule,
      value: distribution[rule].layers[layer].number,
      unit: 'count',
      category: 'clock_robustness_dfm',
      rule,
      layer,
    })),
  )
  await writeJson(join(drc, 'analysis/qor_hotspots.json'), {
    schema_version: 3,
    hotspots: drcHotspots,
  })
  snapshot.hotspotPreview = {
    hotspots: [
      { stepId: 'placement', ...hotspot },
      ...drcHotspots.map((record) => ({ stepId: 'drc', ...record })),
    ],
    hotspotCount: drcHotspots.length + 1,
    hotspotsTruncated: false,
  }
  const checks = await jsonFile<{ checklist: EccSnapshotChecklistItem[] }>(
    join(workspaceDir, 'home/checklist.json'),
  )
  const finding = {
    id: 'quality.emir.supply_coverage',
    title: 'Supply coverage',
    step: 'emir',
    category: 'quality',
    policy: 'warn',
    owner: 'checklist',
    blocked: false,
    state: 'pass',
    summary: 'VDD and VSS maps are available.',
    evidence: [{ kind: 'report', path: join(basename(emir), 'report/ir_drop.json') }],
  }
  checks.checklist = checks.checklist.filter((i) => i.id !== finding.id).concat(finding)
  snapshot.checklist.items = checks.checklist.map(
    ({ id, title, state, blocked, step, category, summary }) => ({
      id,
      title,
      state,
      blocked,
      step,
      category,
      summary,
    }),
  )
  await writeJson(join(workspaceDir, 'home/checklist.json'), checks)
  await seedTrendMetrics(workspaceDir, snapshot, 0)
  for (const ref of snapshot.artifacts)
    if (statSync(join(workspaceDir, ref.reference), { throwIfNoEntry: false })?.isFile())
      ref.availability = 'available'
  await writeJson(path, snapshot)
}

export async function seedMultiWorkspaceProject(outDir: string) {
  const seed = await createSeededBackendWorkspace({ outDir })
  const workspaces = [seed.workspace]
  try {
    for (const id of ['ws_opt1', 'ws_inconsistent']) {
      workspaces.push(
        await seed.service.createWorkspace({
          ...seed.request,
          commandId: randomUUID(),
          targetDirectory: join(seed.projectRoot, id),
        }),
      )
    }
    for (const [index, ws] of workspaces.entries()) {
      const path = join(ws.directory, 'home/engineering-snapshot.json')
      const snapshot = await jsonFile<FixtureSnapshot>(path)
      await seedTrendMetrics(ws.directory, snapshot, -index * 120)
      await writeJson(path, snapshot)
    }
    // Doctor can repair an existing, valid directory whose registration is missing.
    await seed.service.mutateProjectManifest(seed.projectRoot, {
      type: 'select-qor-baseline',
      workspaceId: 'ws_baseline',
    })
    const path = join(seed.projectRoot, 'project.json')
    const manifest = await jsonFile<{ workspaces: { workspace_id: string }[] }>(path)
    manifest.workspaces = manifest.workspaces.filter(
      (ws) => ws.workspace_id !== 'ws_inconsistent',
    )
    await writeJson(path, manifest)
    return { ...seed, workspaces }
  } catch (error) {
    await seed.cleanup()
    throw error
  }
}
