import { constants } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { readFileRange } from '../readFileRange'
import {
  projectManifestForPresentation,
  type EccProjectManifest,
  type ProjectManifest,
} from '@ecos-studio/shared'
import { isWorkspaceStepDirectory } from '../workspaceStepDirectory'

const PROJECT_MAX_BYTES = 4 * 1024 * 1024
const FLOW_MAX_BYTES = 4 * 1024 * 1024
const SUPPORTED_FLOW_SCHEMA_VERSIONS = new Set<number>([1, 3])
// ECC publishes JSON via a same-directory temp file + atomic rename, so a
// read can briefly race the replacement and observe ENOENT on the old path.
const ENOENT_RETRY_ATTEMPTS = 2
const ENOENT_RETRY_DELAY_MS = 75

export interface PersistedFlowStep {
  attemptId?: string
  attemptStartedAt?: number
  category?: 'PNR' | 'CHECKER'
  inputStep?: string
  directory: string
  checklistBlocked?: boolean
  checklistFailedItems?: string[]
  checklistStatus?: 'passed' | 'blocked' | 'attention' | 'unknown'
  failureMessage?: string
  name: string
  peakMemory: number
  runtime: string
  state: string
  tool: string
}

export interface PersistedFlowStepTopology {
  stage: number
  designSource: string | null
  needs: Record<string, string | null>
}

export interface PersistedFlowTopology {
  schemaVersion: 1
  steps: Record<string, PersistedFlowStepTopology>
}

export interface PersistedFlow {
  steps: PersistedFlowStep[]
  topology?: PersistedFlowTopology
  topologyInvalid?: boolean
}

export async function readProjectManifest(projectRoot: string): Promise<ProjectManifest> {
  const root = await realpath(projectRoot)
  if (!(await stat(root)).isDirectory())
    throw new Error('Project root is not a directory.')
  const raw = await readBoundedJson(join(root, 'project.json'), PROJECT_MAX_BYTES)
  if (!isProjectManifest(raw)) throw new Error('Project Manifest is invalid.')
  return projectManifestForPresentation(raw, root)
}

export async function discoverProject(
  directory: string,
  knownProjectRoots: readonly string[] = [],
): Promise<{ projectId: string; projectRoot: string } | null> {
  const target = await realpath(directory)
  const candidates = [...ancestorPaths(target), ...knownProjectRoots]
  const seen = new Set<string>()
  for (const candidate of candidates) {
    const root = resolve(candidate)
    if (seen.has(root)) continue
    seen.add(root)
    let manifest: ProjectManifest
    try {
      manifest = await readProjectManifest(root)
    } catch {
      continue
    }
    if (
      manifest.workspaces.some(
        (workspace) => resolve(workspace.workspace_path) === resolve(target),
      ) ||
      resolve(root) === resolve(target)
    ) {
      return { projectId: manifest.project_id, projectRoot: root }
    }
  }
  return null
}

export async function readWorkspaceFlow(directory: string): Promise<PersistedFlow> {
  return await readWorkspaceFlowFile(join(directory, 'home', 'flow.json'))
}

export async function readWorkspaceFlowFile(path: string): Promise<PersistedFlow> {
  return parseWorkspaceFlow(await readBoundedJson(path, FLOW_MAX_BYTES))
}

export function parseWorkspaceFlow(raw: unknown): PersistedFlow {
  if (
    !isRecord(raw) ||
    typeof raw.schema_version !== 'number' ||
    !SUPPORTED_FLOW_SCHEMA_VERSIONS.has(raw.schema_version) ||
    !Array.isArray(raw.steps) ||
    raw.steps.length > 4096
  ) {
    throw new Error('Workspace flow is invalid.')
  }
  const steps = raw.steps.map((value): PersistedFlowStep => {
    if (
      !isRecord(value) ||
      ((raw.schema_version === 3 || value.directory !== undefined) &&
        !isWorkspaceStepDirectory(value.directory)) ||
      typeof value.name !== 'string' ||
      !value.name ||
      value.name.length > 256 ||
      typeof value.state !== 'string' ||
      !value.state ||
      value.state.length > 64 ||
      (value.tool !== undefined &&
        (typeof value.tool !== 'string' || value.tool.length > 256)) ||
      (value.runtime !== undefined &&
        (typeof value.runtime !== 'string' || value.runtime.length > 128)) ||
      (value['peak memory (mb)'] !== undefined &&
        (typeof value['peak memory (mb)'] !== 'number' ||
          !Number.isFinite(value['peak memory (mb)']) ||
          value['peak memory (mb)'] < 0))
    ) {
      throw new Error('Workspace flow step is invalid.')
    }
    const checklist = isRecord(value.checklist_status) ? value.checklist_status : null
    const observation = isRecord(value.resource_observation)
      ? value.resource_observation
      : null
    const startedAt =
      typeof observation?.started_at === 'string'
        ? Date.parse(observation.started_at)
        : NaN
    const inputStep =
      value.input_step || (isRecord(value.info) ? value.info.input_step : null)
    const checklistBlocked =
      checklist?.status === 'blocked' || checklist?.blocked === true
    const checklistStatus = checklistBlocked ? 'blocked' : checklist?.status
    const checklistFailedItems = Array.isArray(checklist?.failed_items)
      ? checklist.failed_items
          .filter(
            (item): item is string =>
              typeof item === 'string' && item.length > 0 && item.length <= 512,
          )
          .slice(0, 64)
      : []
    return {
      ...(typeof observation?.attempt_id === 'string' && Number.isFinite(startedAt)
        ? { attemptId: observation.attempt_id, attemptStartedAt: startedAt }
        : {}),
      ...(value.category === 'PNR' || value.category === 'CHECKER'
        ? { category: value.category }
        : {}),
      ...(typeof inputStep === 'string' && inputStep ? { inputStep } : {}),
      ...(checklistBlocked
        ? {
            checklistBlocked: true,
            ...(checklistFailedItems.length ? { checklistFailedItems } : {}),
          }
        : {}),
      directory: typeof value.directory === 'string' ? value.directory : '',
      ...(checklistStatus === 'passed' ||
      checklistStatus === 'blocked' ||
      checklistStatus === 'attention' ||
      checklistStatus === 'unknown'
        ? { checklistStatus }
        : {}),
      name: value.name,
      peakMemory:
        typeof value['peak memory (mb)'] === 'number' ? value['peak memory (mb)'] : 0,
      runtime: typeof value.runtime === 'string' ? value.runtime : '',
      state: value.state,
      tool: typeof value.tool === 'string' ? value.tool : '',
    }
  })
  if (!('topology' in raw) || raw.topology === undefined) {
    return { steps }
  }
  const topology = parseFlowTopology(raw.topology, steps)
  return topology ? { steps, topology } : { steps, topologyInvalid: true }
}

function parseFlowTopology(
  rawTopology: unknown,
  steps: readonly PersistedFlowStep[],
): PersistedFlowTopology | undefined {
  if (
    !isRecord(rawTopology) ||
    rawTopology.schema_version !== 1 ||
    !isRecord(rawTopology.steps)
  ) {
    return undefined
  }
  const rawSteps = rawTopology.steps
  if (Object.keys(rawSteps).length !== steps.length) return undefined

  const stageOf = new Map<string, number>()
  const parsedSteps: Record<string, PersistedFlowStepTopology> = Object.create(null)
  let previousStage = 0

  for (const step of steps) {
    if (
      stageOf.has(step.name) ||
      !Object.prototype.hasOwnProperty.call(rawSteps, step.name)
    ) {
      return undefined
    }
    const entry = rawSteps[step.name]
    if (
      !isRecord(entry) ||
      !Number.isSafeInteger(entry.stage) ||
      (entry.stage as number) < Math.max(1, previousStage) ||
      (entry.stage as number) > previousStage + 1 ||
      !isRecord(entry.needs)
    ) {
      return undefined
    }
    const stage = entry.stage as number
    const designSource = entry.design_source
    if (
      designSource !== null &&
      (typeof designSource !== 'string' ||
        (stageOf.get(designSource) ?? Infinity) >= stage)
    ) {
      return undefined
    }
    if (step.inputStep && designSource !== step.inputStep) return undefined

    const needs: Record<string, string | null> = {}
    for (const [capability, producer] of Object.entries(entry.needs)) {
      if (
        !/^[a-z][a-z0-9_]*$/.test(capability) ||
        capability === 'constructor' ||
        capability === '__proto__'
      ) {
        return undefined
      }
      if (
        producer !== null &&
        (typeof producer !== 'string' || (stageOf.get(producer) ?? Infinity) >= stage)
      ) {
        return undefined
      }
      needs[capability] = producer
    }

    previousStage = stage
    stageOf.set(step.name, stage)
    parsedSteps[step.name] = { stage, designSource, needs }
  }

  return {
    schemaVersion: 1,
    steps: Object.assign({}, parsedSteps),
  }
}

export async function readStepWorkerFailure(
  workspace: string,
  step: PersistedFlowStep,
  runStartedAt?: number,
): Promise<string | undefined> {
  if (
    (step.state !== 'Incomplete' && step.state !== 'Invalid') ||
    !step.attemptId ||
    step.attemptStartedAt === undefined ||
    (runStartedAt !== undefined &&
      step.attemptStartedAt < Math.floor(runStartedAt * 1000))
  )
    return
  try {
    const root = await realpath(workspace)
    const log = join(root, step.directory, 'log')
    if ((await realpath(log)) !== log) return
    const result = await readBoundedJsonOnce(
      join(log, 'step-worker.v1.json'),
      FLOW_MAX_BYTES,
    )
    if (
      !isRecord(result) ||
      result.schema_version !== 1 ||
      result.attempt_id !== step.attemptId ||
      result.done !== true ||
      result.ok !== false ||
      typeof result.error !== 'string'
    )
      return
    return (
      result.error
        .replace(/\p{Cc}/gu, ' ')
        .trim()
        .slice(0, 500) || undefined
    )
  } catch {
    // A worker that never started or was killed may not have published a result.
  }
}

export function workspaceEntryForDirectory(
  manifest: ProjectManifest,
  directory: string,
): ProjectManifest['workspaces'][number] | null {
  const target = resolve(directory)
  return (
    manifest.workspaces.find(
      (workspace) => resolve(workspace.workspace_path) === target,
    ) ?? null
  )
}

export function workspaceDirectoryForId(
  manifest: ProjectManifest,
  workspaceId: string,
): string {
  const entry = manifest.workspaces.find(
    (workspace) => workspace.workspace_id === workspaceId,
  )
  if (!entry) throw new Error(`Workspace is not declared: ${workspaceId}`)
  return resolve(entry.workspace_path)
}

export async function readBoundedJson(path: string, maxBytes: number): Promise<unknown> {
  let attempt = 0
  while (true) {
    try {
      return await readBoundedJsonOnce(path, maxBytes)
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== 'ENOENT' ||
        attempt >= ENOENT_RETRY_ATTEMPTS
      ) {
        throw error
      }
      attempt += 1
      await delay(ENOENT_RETRY_DELAY_MS)
    }
  }
}

async function readBoundedJsonOnce(path: string, maxBytes: number): Promise<unknown> {
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const handle = await open(path, flags)
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > maxBytes)
      throw new Error(`File is too large: ${path}`)
    const buffer = await readFileRange(handle, info.size)
    return JSON.parse(buffer.toString('utf8'))
  } finally {
    await handle.close()
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function isProjectManifest(value: unknown): value is EccProjectManifest {
  if (!isRecord(value)) return false
  return (
    value.schema_version === 1 &&
    typeof value.project_id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.design_name === 'string' &&
    typeof value.root_path === 'string' &&
    isRecord(value.base_design) &&
    isRecord(value.objectives) &&
    Array.isArray(value.workspaces) &&
    value.workspaces.length <= 4096 &&
    value.workspaces.every(isWorkspaceEntry)
  )
}

function isWorkspaceEntry(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.workspace_id === 'string' &&
    typeof value.workspace_path === 'string' &&
    (isAbsolute(value.workspace_path) ||
      value.workspace_path
        .replace(/\\/g, '/')
        .split('/')
        .every((part) => part !== '..'))
  )
}

function ancestorPaths(path: string): string[] {
  const result: string[] = []
  let current = resolve(path)
  while (true) {
    result.push(current)
    const parent = dirname(current)
    if (parent === current) return result
    current = parent
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}
