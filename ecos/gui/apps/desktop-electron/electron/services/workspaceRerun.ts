import { createHash } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

import {
  flowStepNameMatches,
  persistedStepName,
  type EccWorkspaceDeriveRequest,
  type DesktopAgentWorkspaceRerunContract,
} from '@ecos-studio/shared'
import { isPathWithinRoot } from './pathScope'
import { isWorkspaceStepDirectory } from './workspaceStepDirectory'
import {
  hasValidWorkspaceRerunDomainUpdates,
  isWorkspaceRerunParameterValue,
  type PreparedRerun,
} from './workspaceRerunDomain'

export {
  executeWorkspaceRerunDomain as executeWorkspaceRerun,
  type PreparedRerun,
} from './workspaceRerunDomain'

const RESERVED_DIRECTORIES = new Set(['home', 'config', 'origin', 'log', 'defview'])
const STEP_STATES = new Set([
  'Invalid',
  'Unstart',
  'Success',
  'Ongoing',
  'Pending',
  'Incomplete',
  'Skipped',
])
const STAGE_OUTPUT_SUFFIXES = ['.def.gz', '.v.gz', '.gds']
const LEC_STEP_TOOLS = new Set(['yosys_lec', 'kepler_formal', 'lec_dual'])

/** Step slug for rerun target directories and ids; spaces are not path-safe. */
function rerunStepSlug(stepName: string): string {
  return stepName.trim().split(/\s+/).join('_').toLowerCase()
}

const AUTHORIZED_KNOBS = {
  place: new Set([
    'place.target_density',
    'place.target_overflow',
    'place.cell_padding_x',
    'place.routability_opt',
    'place.density_weight',
    'place.gp_noise_ratio',
    'place.num_threads',
  ]),
  CTS: new Set([
    'cts.skew_bound',
    'cts.max_buf_tran',
    'cts.root_input_slew',
    'cts.max_sink_tran',
    'cts.max_cap',
    'cts.wire_width',
    'cts.max_fanout',
    'cts.routing_layer',
    'cts.buffer_type',
  ]),
  legalization: new Set([
    'legalization.cell_padding_x',
    'legalization.bndry_padding_x',
    'legalization.bndry_padding_y',
    'legalization.detailed_place_flag',
    'legalization.num_threads',
    'legalization.deterministic',
  ]),
  route: new Set([
    'route.bottom_layer',
    'route.top_layer',
    'route.thread_number',
    'route.enable_timing',
  ]),
}

const RANGED_KNOBS = new Map<string, readonly [number, number]>([
  ['place.target_density', [0.1, 0.95]],
  ['place.target_overflow', [0, 1]],
  ['place.gp_noise_ratio', [0, 1]],
  ['cts.skew_bound', [0, 1]],
  ['cts.max_fanout', [1, 200]],
])
const INTEGER_KNOBS = new Set([
  'place.num_threads',
  'cts.max_fanout',
  'legalization.bndry_padding_x',
  'legalization.bndry_padding_y',
  'legalization.num_threads',
  'route.thread_number',
])
const ZERO_BASED_INTEGER_KNOBS = new Set([
  'place.cell_padding_x',
  'legalization.cell_padding_x',
])
const BOOLEAN_KNOBS = new Set([
  'place.routability_opt',
  'legalization.detailed_place_flag',
  'legalization.deterministic',
  'route.enable_timing',
])

export async function prepareWorkspaceRerun(
  contract: DesktopAgentWorkspaceRerunContract,
  derive: (request: EccWorkspaceDeriveRequest) => Promise<{ directory: string }>,
): Promise<PreparedRerun> {
  const request = await verifyWorkspaceRerunContract(contract)
  const { targetDirectory, resetFromStep } = request
  const { directory } = await derive(request)
  if (directory !== targetDirectory) throw new Error('Workspace rerun target mismatch.')
  return { directory, stepName: resetFromStep }
}

function parseWorkspaceFlow(flowBytes: Buffer) {
  try {
    const flow = JSON.parse(flowBytes.toString('utf8')) as {
      schema_version?: unknown
      steps?: unknown
    }
    if (flow?.schema_version !== 3 || !Array.isArray(flow.steps))
      throw new Error('expected schema 3 with steps')
    const names = new Set<string>()
    const directories = new Set<string>()
    return flow.steps.map((step: Record<string, unknown>) => {
      const { name, tool, state, directory, category } = step
      if (
        typeof name !== 'string' ||
        !/^(?:[A-Za-z0-9][A-Za-z0-9 _-]{0,127}|lec@[a-z][a-z0-9_]*)$/.test(name) ||
        names.has(persistedStepName(name)) ||
        typeof tool !== 'string' ||
        !/^[A-Za-z0-9_-]+$/.test(tool) ||
        typeof state !== 'string' ||
        !STEP_STATES.has(state) ||
        !isWorkspaceStepDirectory(directory) ||
        !/^[A-Za-z0-9_@-]+$/.test(directory) ||
        RESERVED_DIRECTORIES.has(directory.toLowerCase()) ||
        directories.has(directory) ||
        (category !== 'PNR' && category !== 'CHECKER')
      )
        throw new Error('invalid or duplicate step')
      names.add(persistedStepName(name))
      directories.add(directory)
      return { name, tool, state, directory }
    })
  } catch (cause) {
    throw new Error('Workspace rerun flow is invalid.', { cause })
  }
}

async function verifyWorkspaceRerunContract(
  contract: DesktopAgentWorkspaceRerunContract,
): Promise<EccWorkspaceDeriveRequest> {
  if (
    contract.schema_version !== 'flow-agent.workspace_rerun_contract.v1' ||
    contract.requires_gui_review !== true ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(contract.design_id) ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(contract.rerun_id) ||
    !/^[a-f0-9]{64}$/.test(contract.source_flow_json_sha256) ||
    !/^[a-f0-9]{64}$/.test(contract.source_stage_artifact_sha256) ||
    !isWorkspaceArtifactReference(contract.source_stage_artifact) ||
    !isAbsolute(contract.source_workspace) ||
    !isAbsolute(contract.target_workspace) ||
    !hasValidWorkspaceRerunDomainUpdates(contract) ||
    !hasAuthorizedParameterPatch(contract.target_step, contract.parameter_patch) ||
    (contract.execution_scope !== 'single_step' &&
      contract.execution_scope !== 'full_flow')
  ) {
    throw new Error('Workspace rerun contract is invalid.')
  }
  const sourceWorkspace = await realpath(contract.source_workspace)
  const targetWorkspace = resolve(contract.target_workspace)
  const expectedTarget = join(
    dirname(sourceWorkspace),
    `${basename(sourceWorkspace)}_rerun_${rerunStepSlug(contract.target_step)}`,
  )
  const targetSuffix = targetWorkspace.slice(expectedTarget.length)
  if (
    !targetWorkspace.startsWith(expectedTarget) ||
    (targetSuffix && !/^_\d{4}$/.test(targetSuffix)) ||
    contract.rerun_id !== basename(targetWorkspace) ||
    dirname(targetWorkspace) !== dirname(sourceWorkspace)
  ) {
    throw new Error('Workspace rerun target is outside the source workspace parent.')
  }
  try {
    await lstat(targetWorkspace)
    throw new Error('Workspace rerun target already exists.')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const sourceHome = await resolvePathWithinWorkspace(
    sourceWorkspace,
    join(sourceWorkspace, 'home'),
    'source home',
  )
  const flowPath = await resolvePathWithinWorkspace(
    sourceWorkspace,
    join(sourceHome, 'flow.json'),
    'source flow evidence',
  )
  const flowBytes = await readFile(flowPath)
  if (sha256(flowBytes) !== contract.source_flow_json_sha256) {
    throw new Error('Workspace rerun source flow evidence is stale.')
  }
  const steps = parseWorkspaceFlow(flowBytes)
  const target = steps.find((step) =>
    flowStepNameMatches(step.name, contract.target_step),
  )
  if (!target) throw new Error('Workspace rerun contract is invalid.')
  if (contract.execution_scope === 'full_flow') {
    const terminus = steps.at(-1)?.name
    if (contract.end_step !== 'Harden' || terminus !== 'harden') {
      throw new Error(
        `Workspace rerun requires Harden as the full-flow end step and flow terminus (found ${terminus}).`,
      )
    }
  } else if (contract.end_step !== contract.target_step) {
    throw new Error('Workspace rerun contract is invalid.')
  }
  if (target.state !== 'Success') {
    throw new Error('Workspace rerun target step is not completed in the source flow.')
  }
  const stageOutputPrefix = `${target.directory}/output/${contract.design_id}_${target.name}`
  const suffixes = LEC_STEP_TOOLS.has(target.tool)
    ? ['_result.json']
    : STAGE_OUTPUT_SUFFIXES
  if (
    !suffixes.some(
      (suffix) => contract.source_stage_artifact === stageOutputPrefix + suffix,
    )
  ) {
    throw new Error('Workspace rerun source artifact does not match the completed stage.')
  }
  const artifact = await resolvePathWithinWorkspace(
    sourceWorkspace,
    join(sourceWorkspace, contract.source_stage_artifact),
    'source artifact evidence',
  )
  if (!(await lstat(artifact)).isFile()) {
    throw new Error('Workspace rerun source artifact is invalid.')
  }
  if (sha256(await readFile(artifact)) !== contract.source_stage_artifact_sha256) {
    throw new Error('Workspace rerun source artifact evidence is stale.')
  }
  return {
    directory: sourceWorkspace,
    resetFromStep: target.name,
    targetDirectory: targetWorkspace,
  }
}

function isWorkspaceArtifactReference(value: string): boolean {
  const segments = value.split('/')
  return (
    Boolean(value) &&
    segments.every((segment) => segment && segment !== '.' && segment !== '..')
  )
}

async function resolvePathWithinWorkspace(
  workspace: string,
  path: string,
  label: string,
): Promise<string> {
  const resolvedPath = await realpath(path)
  if (!isPathWithinRoot(resolvedPath, workspace)) {
    throw new Error(`Workspace rerun ${label} is outside the workspace root.`)
  }
  if (resolvedPath !== resolve(path)) {
    throw new Error(`Workspace rerun ${label} cannot be a symlink.`)
  }
  return resolvedPath
}

function hasAuthorizedParameterPatch(
  targetStep: string,
  patch: DesktopAgentWorkspaceRerunContract['parameter_patch'],
): boolean {
  if (!Array.isArray(patch) || patch.length > 16) return false
  if (!patch.length) return true
  const allowed = AUTHORIZED_KNOBS[targetStep as keyof typeof AUTHORIZED_KNOBS]
  if (!(allowed instanceof Set)) return false
  const knobs = new Set<string>()
  return patch.every((item) => {
    if (!allowed.has(item.knob_id) || knobs.has(item.knob_id)) return false
    knobs.add(item.knob_id)
    return isWorkspaceRerunParameterValue(item.value) && isAuthorizedValue(item)
  })
}

function isAuthorizedValue(
  item: DesktopAgentWorkspaceRerunContract['parameter_patch'][number],
): boolean {
  const { knob_id: knobId, value } = item
  const range = RANGED_KNOBS.get(knobId)
  const zeroBased = ZERO_BASED_INTEGER_KNOBS.has(knobId)
  if (zeroBased || INTEGER_KNOBS.has(knobId)) {
    return (
      typeof value === 'number' &&
      Number.isInteger(value) &&
      value >= (zeroBased ? 0 : 1) &&
      (!range || (value >= range[0] && value <= range[1]))
    )
  }
  if (range) return typeof value === 'number' && value >= range[0] && value <= range[1]
  if (BOOLEAN_KNOBS.has(knobId)) return typeof value === 'boolean'
  if (knobId === 'cts.routing_layer') {
    return (
      Array.isArray(value) &&
      value.length > 0 &&
      value.every(
        (layer) => typeof layer === 'number' && Number.isInteger(layer) && layer >= 1,
      ) &&
      new Set<unknown>(value).size === value.length
    )
  }
  if (knobId === 'cts.buffer_type') {
    return (
      Array.isArray(value) &&
      value.length > 0 &&
      value.every((buffer) => typeof buffer === 'string') &&
      new Set<unknown>(value).size === value.length
    )
  }
  if (knobId === 'route.bottom_layer' || knobId === 'route.top_layer') {
    return typeof value === 'string' && value.trim().length > 0
  }
  return typeof value === 'number' && value >= 0
}

function sha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex')
}
