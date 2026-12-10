import { constants } from 'node:fs'
import { access, cp, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import {
  validateEngineeringSnapshot,
  type ProjectDoctorCheckResult,
  type ProjectManifest,
} from '@ecos-studio/shared'
import { EccCliRuntimeService } from '../../electron/services/eccCli/runtimeService'
import { launchE2EApp, repoRoot } from './launch'
import type { WorkspaceJourney } from './journey'

async function installation(roots: (string | undefined)[], file: string, mode: number) {
  for (const root of roots) {
    if (!root) continue
    const path = resolve(root, file)
    if (
      await access(path, mode)
        .then(() => stat(path))
        .then((s) => s.isFile())
        .catch(() => false)
    )
      return resolve(root)
  }
  throw new Error(`Missing ${file} under ${roots.filter(Boolean).join(', ')}`)
}

export async function readManifest(root: string): Promise<ProjectManifest> {
  return JSON.parse(await readFile(join(root, 'project.json'), 'utf8'))
}

const measurements = [
  ['sta', 'sta_setup_wns', 'Setup WNS', 'ns', 'timing', -2, -1],
  ['sta', 'sta_setup_tns', 'Setup TNS', 'ns', 'timing', -18, -8],
  ['placement', 'die_area', 'Die area', 'um2', 'area_cost', 12000, 11000],
  ['power_analysis', 'power_total_mw', 'Total power', 'mW', 'power_integrity', 5, 4],
  ['drc', 'drc_count', 'DRC', 'count', 'routability_physical', 3, 1],
] as const

interface Step {
  name: string
  state: string
  directory: string
}
async function completeWorkspace(
  directory: string,
  baseline: boolean,
  service: EccCliRuntimeService,
  workspaceHandle: string,
  layouts: boolean,
) {
  const flowPath = join(directory, 'home/flow.json')
  const snapshotPath = join(directory, 'home/engineering-snapshot.json')
  const flow = JSON.parse(await readFile(flowPath, 'utf8')) as { steps: Step[] }
  const snap = JSON.parse(await readFile(snapshotPath, 'utf8'))
  const metrics = measurements.map(([scope, id, display_name, unit, category, a, b]) => ({
    id,
    display_name,
    unit,
    category,
    scope,
    value: baseline ? a : b,
    corner: null,
    direction: category === 'timing' ? 'higher_is_better' : 'lower_is_better',
    analysis_group: scope,
    rating: { gate: false, score: true, trend: true },
    project_role: 'final',
    step_role: 'primary',
    confidence: 'high',
    source: { kind: 'feature', path: 'feature/measurements.json', selector: '/' + id },
  }))
  for (const step of flow.steps) {
    step.state = 'Success'
    const stateFile = join(directory, step.directory, 'state.json')
    const state = await readFile(stateFile, 'utf8').catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (state)
      await writeFile(
        stateFile,
        JSON.stringify({ ...JSON.parse(state), state: 'Success' }),
      )
    const records = metrics.filter((m) => m.scope === step.name.toLowerCase())
    if (!records.length) continue
    const analysis = join(directory, step.directory, 'analysis')
    await mkdir(analysis, { recursive: true })
    await writeFile(
      join(directory, step.directory, 'feature/measurements.json'),
      JSON.stringify(Object.fromEntries(records.map((r) => [r.id, r.value]))),
    )
    await writeFile(
      join(analysis, 'qor_metrics.json'),
      JSON.stringify({ schema_version: 3, metrics: records }),
    )
  }
  for (const step of [...snap.flow.steps, ...snap.stepOutputs.steps])
    step.state = 'Success'
  if (layouts) {
    const netlist = snap.stepOutputs.steps.find(
      (entry: { step: string }) => entry.step === 'synthesis',
    ).verilog
    await writeFile(
      join(directory, netlist.path),
      gzipSync('module gcd(input clk); endmodule\n'),
    )
    netlist.exists = true
  }
  snap.analysis.steps = flow.steps
  snap.qorAssessment.metrics = metrics
  snap.metrics = metrics
  for (const artifact of snap.artifacts) {
    if (
      artifact.kind === 'qor_metrics' &&
      metrics.some((m) => m.scope === artifact.stepId)
    )
      artifact.availability = 'available'
    if (
      !layouts ||
      !['prefloorplan', 'macroplacement'].includes(
        artifact.stepId?.toLowerCase().replaceAll('_', ''),
      )
    )
      continue
    if (artifact.kind !== 'layout_geometry') continue
    const output = snap.stepOutputs.steps.find(
      (entry: { step: string }) => entry.step === artifact.stepId,
    )
    const defPath = join(directory, output.def.path)
    const width = artifact.stepId === 'pre_floorplan' ? 80000 : 82000
    const def = [
      'VERSION 5.8 ;',
      'DIVIDERCHAR "/" ;',
      'BUSBITCHARS "[]" ;',
      'DESIGN gcd ;',
      'UNITS DISTANCE MICRONS 1000 ;',
      `DIEAREA ( 0 0 ) ( ${width} 80000 ) ;`,
      'COMPONENTS 0 ;',
      'END COMPONENTS',
      'END DESIGN',
      '',
    ].join('\n')
    await writeFile(defPath, gzipSync(def))
    const view = await service.defView({ workspaceHandle, defPath })
    await cp(
      dirname(view.geometryManifestPath),
      dirname(join(directory, artifact.reference)),
      { recursive: true },
    )
    output.def.exists = true
    artifact.availability = 'available'
  }
  await writeFile(flowPath, JSON.stringify(flow))
  const projected = validateEngineeringSnapshot(snap)
  if (
    !projected.ok ||
    projected.sections.flow.status !== 'ready' ||
    projected.sections.metrics.status !== 'ready' ||
    projected.sections.artifacts.status !== 'ready'
  ) {
    throw new Error(
      'Invalid completed workspace projection for ' +
        directory +
        ': ' +
        JSON.stringify(projected.ok ? projected.sections : projected.issue),
    )
  }
  await writeFile(snapshotPath, JSON.stringify(snap))
}

async function seed(outDir: string, candidate: 'ws_active' | 'ws_opt1') {
  const bin = await installation(
    [
      process.env.ECOS_E2E_ECC_BIN_DIR,
      process.env.ECOS_ECC_BIN_DIR,
      join(repoRoot, 'ecc/.venv/bin'),
    ],
    'ecc',
    constants.X_OK,
  )
  const pdk = await installation(
    [
      process.env.ECOS_E2E_PDK_ROOT,
      process.env.CHIPCOMPILER_ICS55_PDK_ROOT,
      join(repoRoot, 'pdk/icsprout55-pdk'),
    ],
    'techfile/icsprout55.layermap',
    constants.R_OK,
  )
  const root = await mkdtemp(join(outDir, 'gcd-'))
  const service = new EccCliRuntimeService({
    resolveLaunch: () => ({ command: join(bin, 'ecc') }),
    envProvider: () => ({ ...process.env, UV_NO_SYNC: '1', HOME: outDir }),
    runtimeId: 'flow-projects-e2e',
  })
  try {
    await service.mutateProjectManifest(root, {
      type: 'create',
      projectType: 'backend',
      name: 'Flow projects',
      designName: 'gcd',
      rtlImport: { verilog: [join(repoRoot, 'ecc/docs/examples/gcd/gcd.v')] },
    })
    const sdc = join(root, 'constraints/design.sdc')
    await mkdir(dirname(sdc), { recursive: true })
    await writeFile(
      sdc,
      'primary_clocks = """\ncreate_clock -name clk -period 10 [get_ports {clk}]\n"""\ngenerated_clocks = ""\nclock_groups = ""\nio_constraints = ""\ntiming_exceptions = ""\n',
    )
    const workspaces: Record<string, WorkspaceJourney> = {}
    for (const id of [
      'ws_baseline',
      candidate,
      ...(candidate === 'ws_opt1' ? ['ws_drift'] : []),
    ]) {
      const directory = join(root, id)
      const ws = await service.createWorkspace({
        commandId: randomUUID(),
        projectMode: 'select',
        projectRoot: root,
        targetDirectory: directory,
        workspaceBindings: { inputs: { sdc }, pdk: { root: pdk } },
        workspaceSpec: {
          design: { name: 'gcd', topModule: 'gcd', clockPort: 'clk' },
          flow: { flowId: 'rtl2gds', fromStepId: 'synthesis', throughStepId: 'harden' },
          inputs: [{ inputId: 'sdc', role: 'sdc' }],
          parameters: { 'design.frequency_mhz': 100, 'floorplan.core_util': 0.45 },
          pdk: { familyId: 'ics55' },
        },
      })
      workspaces[id] = {
        projectRoot: root,
        workspaceDir: directory,
        workspaceHandle: ws.workspaceHandle,
        workspaceRevision: ws.workspaceRevision ?? 1,
        designName: 'gcd',
      }
      if (id !== 'ws_drift')
        await completeWorkspace(
          directory,
          id === 'ws_baseline',
          service,
          ws.workspaceHandle,
          candidate === 'ws_active',
        )
    }
    await service.mutateProjectManifest(root, {
      type: 'select-qor-baseline',
      workspaceId: 'ws_baseline',
    })
    if (candidate === 'ws_opt1') {
      const manifest = await readManifest(root)
      manifest.workspaces = manifest.workspaces.filter(
        (w) => w.workspace_id !== 'ws_drift',
      )
      await writeFile(join(root, 'project.json'), JSON.stringify(manifest))
      const report = await service.callRuntime<ProjectDoctorCheckResult>(
        'project.doctor.check',
        { projectDir: root },
      )
      if (
        report.findings.length !== 1 ||
        report.findings[0].check !== 'unregistered-directory' ||
        report.findings[0].workspace_id !== 'ws_drift'
      ) {
        throw new Error('Unexpected project doctor report: ' + JSON.stringify(report))
      }
    }
    return {
      root,
      pdkRoot: pdk,
      workspaces,
      launch: () =>
        launchE2EApp(outDir, {
          adjustEnv: (env) => {
            env.ECOS_ECC_BIN_DIR = bin
            env.CHIPCOMPILER_ICS55_PDK_ROOT = pdk
          },
        }),
    }
  } finally {
    await service.shutdown()
  }
}
export async function seedFlowWorkspace(outDir: string) {
  const fixture = await seed(outDir, 'ws_active')
  const manifest = await readManifest(fixture.root)
  const requirement = { familyId: 'ics55', version: null, manualConfig: null }
  return { ...fixture, projectId: manifest.project_id, requirement }
}
export const seedProjectsHubFixture = (outDir: string) => seed(outDir, 'ws_opt1')
