import { constants } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import {
  isRetiredEccFlowStep,
  isLegacyFlowStep,
  parsePersistedStepFailure,
  parsePersistedStepNotices,
  type EccRuntimeStepSnapshot,
  projectManifestForPresentation,
  normalizeProjectManifestMpc,
  type EccProjectManifest,
  type ProjectManifest,
} from '@ecos-studio/shared'
import { isWorkspaceStepDirectory } from '../workspaceStepDirectory'

export const PROJECT_MAX_BYTES = 4 * 1024 * 1024
const FLOW_MAX_BYTES = 4 * 1024 * 1024
const WORKSPACE_COMMANDS_MAX_BYTES = 4 * 1024 * 1024
const WORKSPACE_CREATE_OPERATIONS = new Set(['create', 'derive', 'refresh'])
const SUPPORTED_FLOW_SCHEMA_VERSIONS = new Set<number>([1, 3])
// ECC publishes JSON via a same-directory temp file + atomic rename, so a
// read can briefly race the replacement and observe ENOENT on the old path.
const ENOENT_RETRY_ATTEMPTS = 2
const ENOENT_RETRY_DELAY_MS = 75

export interface PersistedFlowStep extends Pick<
  EccRuntimeStepSnapshot,
  'failure' | 'notices'
> {
  directory?: string
  checklistBlocked?: boolean
  checklistFailedItems?: string[]
  name: string
  peakMemory: number
  runtime: string
  state: string
  tool: string
}

export interface PersistedFlow {
  runId?: string
  cancelled?: boolean
  steps: PersistedFlowStep[]
}

export async function readProjectManifest(projectRoot: string): Promise<ProjectManifest> {
  const root = await realpath(projectRoot)
  if (!(await stat(root)).isDirectory())
    throw new Error('Project root is not a directory.')
  const raw = await readBoundedJson(join(root, 'project.json'), PROJECT_MAX_BYTES)
  return projectManifestFromRaw(raw, root)
}

export function projectManifestFromRaw(raw: unknown, root: string): ProjectManifest {
  if (!isProjectManifest(raw)) throw new Error('Project Manifest is invalid.')
  const manifest = projectManifestForPresentation(raw, root)
  if (manifest.mpc?.contract_version === 'mpc66_v1') {
    manifest.mpc = normalizeProjectManifestMpc(manifest.mpc)
  }
  return manifest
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

export async function readWorkspaceCreateCommandIds(
  directory: string,
): Promise<string[]> {
  const ledger = await readBoundedJson(
    join(directory, 'home', 'workspace-commands.json'),
    WORKSPACE_COMMANDS_MAX_BYTES,
  ).catch(() => null)
  if (!isRecord(ledger) || ledger.schemaVersion !== 1 || !isRecord(ledger.commands))
    return []
  return Object.entries(ledger.commands).flatMap(([commandId, entry]) =>
    isRecord(entry) &&
    isRecord(entry.metadata) &&
    typeof entry.metadata.operation === 'string' &&
    WORKSPACE_CREATE_OPERATIONS.has(entry.metadata.operation)
      ? [commandId]
      : [],
  )
}

export function isHistoricalWorkspaceStep(step: {
  name?: unknown
  tool?: unknown
  directory?: unknown
}) {
  const anchor = typeof step.name === 'string' ? step.name.replace(/^lec@/i, '') : ''
  return (
    isRetiredEccFlowStep(anchor) ||
    isLegacyFlowStep(anchor) ||
    (typeof step.tool === 'string' && /^(dreamplace|sizer)$/i.test(step.tool)) ||
    (typeof step.directory === 'string' && /_(dreamplace|sizer)$/i.test(step.directory))
  )
}

export function assertActiveStep(name: string) {
  if (isHistoricalWorkspaceStep({ name }))
    throw new Error(
      'Historical ECC steps are read-only. Create a PlaceOpt workspace to run this flow.',
    )
}

/** Check the current ledger at mutation time, keeping historical reads unchanged. */
export async function assertActiveWorkspace(directory: string) {
  const flow = await readBoundedJsonOnce(
    join(directory, 'home', 'flow.json'),
    FLOW_MAX_BYTES,
  ).catch((error) => {
    if (error.code !== 'ENOENT') throw error
    // A newly created workspace may not have published its first flow yet.
    return null
  })
  if (!isRecord(flow) || !Array.isArray(flow.steps)) return
  for (const step of flow.steps) {
    if (isRecord(step) && isHistoricalWorkspaceStep(step))
      throw new Error(
        'Historical ECC workspaces are read-only. Create a PlaceOpt workspace to run this flow.',
      )
  }
}

export async function readWorkspaceFlow(directory: string): Promise<PersistedFlow> {
  return await readWorkspaceFlowFile(join(directory, 'home', 'flow.json'))
}

export async function readWorkspaceFlowFile(path: string): Promise<PersistedFlow> {
  const raw = await readBoundedJson(path, FLOW_MAX_BYTES)
  if (
    !isRecord(raw) ||
    typeof raw.schema_version !== 'number' ||
    !SUPPORTED_FLOW_SCHEMA_VERSIONS.has(raw.schema_version) ||
    !Array.isArray(raw.steps) ||
    raw.steps.length > 4096
  ) {
    throw new Error('Workspace flow is invalid.')
  }
  const steps = raw.steps.map((value) => {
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
    const checklistBlocked =
      checklist?.status === 'blocked' || checklist?.blocked === true
    const checklistFailedItems = Array.isArray(checklist?.failed_items)
      ? checklist.failed_items
          .filter(
            (item): item is string =>
              typeof item === 'string' && item.length > 0 && item.length <= 512,
          )
          .slice(0, 64)
      : []
    const failure = parsePersistedStepFailure(value.failure)
    const notices = parsePersistedStepNotices(value.notices)
    return {
      ...(failure && { failure }),
      ...(notices.length && { notices }),
      ...(typeof value.directory === 'string' ? { directory: value.directory } : {}),
      ...(checklistBlocked
        ? {
            checklistBlocked: true,
            ...(checklistFailedItems.length ? { checklistFailedItems } : {}),
          }
        : {}),
      name: value.name,
      peakMemory:
        typeof value['peak memory (mb)'] === 'number' ? value['peak memory (mb)'] : 0,
      runtime: typeof value.runtime === 'string' ? value.runtime : '',
      state: value.state,
      tool: typeof value.tool === 'string' ? value.tool : '',
    }
  })
  return {
    steps,
    ...(typeof raw.run_id === 'string' &&
      raw.run_id.length <= 256 && { runId: raw.run_id }),
    ...(typeof raw.state === 'string' &&
      /^cancell?ed$/i.test(raw.state) && { cancelled: true }),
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

async function readBoundedJson(path: string, maxBytes: number): Promise<unknown> {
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
  // Opening a FIFO for reading can block before the regular-file check below.
  const flags =
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  const handle = await open(path, flags)
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > maxBytes)
      throw new Error(`File is too large: ${path}`)
    const buffer = Buffer.alloc(info.size)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'))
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
