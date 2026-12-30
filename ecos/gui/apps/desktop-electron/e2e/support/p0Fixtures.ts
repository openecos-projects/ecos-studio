import { gzipSync } from 'node:zlib'
import { constants, accessSync, statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type {
  EccWorkspaceCreateRequest,
  EccPersistedEngineeringSnapshot,
  EccSnapshotChecklistItem,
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
