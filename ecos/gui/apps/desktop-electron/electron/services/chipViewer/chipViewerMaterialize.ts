import type { WorkspaceOverviewCore } from '@ecos-studio/shared'
import { dirname, isAbsolute, join } from 'node:path'
import {
  discoverProject,
  readProjectManifest,
  workspaceEntryForDirectory,
} from '../eccCli/persistedState'
import { assertContainedPath } from './chipViewerManifest'

/** Share a step's result with opens, but only its completion with workspace writers. */
export class WorkspaceMaterializations {
  private readonly tasks = new Map<string, Map<string, Promise<void>>>()

  pending(workspace: string, step: string): Promise<void> | undefined {
    return this.tasks.get(workspace)?.get(step.trim().toLowerCase())
  }

  run(workspace: string, step: string, start: () => Promise<void>): Promise<void> {
    const pending = this.pending(workspace, step)
    if (pending) return pending
    const steps = this.tasks.get(workspace) ?? new Map<string, Promise<void>>()
    const key = step.trim().toLowerCase()
    const task = start().finally(() => {
      steps.delete(key)
      if (!steps.size) this.tasks.delete(workspace)
    })
    steps.set(key, task)
    this.tasks.set(workspace, steps)
    return task
  }

  // The caller must already hold the run/save guard so no new worker can enter.
  async drain(workspace: string): Promise<void> {
    const steps = this.tasks.get(workspace)
    if (steps) await Promise.allSettled(steps.values())
  }
}

export function findLatestMaterializableStep({
  flow,
  artifacts,
}: WorkspaceOverviewCore): string | null {
  if (
    (flow.status !== 'ready' && flow.status !== 'partial') ||
    flow.data.steps.some((step) => step.state === 'running') ||
    (artifacts?.status !== 'ready' && artifacts?.status !== 'partial')
  )
    return null

  const steps = new Set<string>()
  for (const artifact of artifacts.data.items) {
    if (
      artifact.kind === 'layout_geometry' &&
      artifact.availability === 'available' &&
      artifact.materializable === true &&
      artifact.sourceRevision === undefined &&
      artifact.stepId?.trim()
    )
      steps.add(artifact.stepId.trim().toLowerCase())
  }
  for (let i = flow.data.steps.length - 1; i >= 0; i--) {
    const step = flow.data.steps[i]
    if (
      step &&
      (step.state === 'succeeded' || step.state === 'warning') &&
      steps.has(step.stepId.trim().toLowerCase())
    ) {
      return step.stepId.trim()
    }
  }
  return null
}

interface SnapshotFiles {
  fileExists(path: string): boolean
  readTextFile(path: string): Promise<string>
  realPath(path: string): Promise<string>
}

/** A present marker owns the attempt: never fall back to a different DEF on corruption. */
export async function canMaterialize(
  files: SnapshotFiles,
  workspace: string,
  manifest: string,
  step: string,
  declaredDef: string | null,
): Promise<boolean> {
  const marker = join(dirname(manifest), 'headless.json')
  const output = dirname(dirname(manifest))
  await assertContainedPath(workspace, marker, files.realPath, 'Headless marker')
  let def = declaredDef
  if (files.fileExists(marker)) {
    const value: unknown = JSON.parse(await files.readTextFile(marker))
    if (!value || typeof value !== 'object') throw new Error('Invalid headless marker')
    const m = value as Record<string, unknown>
    if (
      m.mode !== 'headless' ||
      m.schema_version !== 2 ||
      m.ready !== true ||
      m.step !== step ||
      typeof m.attempt_id !== 'string' ||
      !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(m.attempt_id) ||
      m.sidecars_dir !== `geometry_sidecars/${m.attempt_id}` ||
      typeof m.def !== 'string' ||
      isAbsolute(m.def) ||
      m.def.split(/[/\\]/).includes('..')
    )
      throw new Error(`Invalid headless marker for ${step}`)
    def = join(output, m.def)
  }
  if (!def) return false
  await assertContainedPath(workspace, def, files.realPath, 'Workspace step DEF')
  if (!/\.def(?:\.gz)?$/.test(def) || /\.pre_edit\.def(?:\.gz)?$/.test(def)) {
    throw new Error(`Invalid declared DEF for ${step}`)
  }
  if (!files.fileExists(def)) throw new Error(`Workspace step DEF does not exist: ${def}`)
  await assertContainedPath(output, def, files.realPath, 'Workspace step DEF')
  return true
}

/** Workspace IDs are project declarations, not directory names or session handles. */
export async function materializeArgs(
  directory: string,
  step: string,
): Promise<string[]> {
  const project = await discoverProject(directory)
  if (!project) throw new Error(`No ECC project declares workspace ${directory}`)
  const manifest = await readProjectManifest(project.projectRoot)
  const workspace = workspaceEntryForDirectory(manifest, directory)
  if (
    !workspace?.workspace_id ||
    manifest.workspaces.filter((w) => w.workspace_id === workspace.workspace_id)
      .length !== 1
  ) {
    throw new Error(`Invalid ECC workspace identity for ${directory}`)
  }
  return [
    'chipview',
    '--project',
    project.projectRoot,
    '--workspace',
    workspace.workspace_id,
    '--step',
    step,
    '--materialize-only',
    '--json',
  ]
}

function readStructuredErrorDetail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text || (!text.startsWith('[') && !text.startsWith('{'))) return null
  try {
    const parsed: unknown = JSON.parse(text)
    const entries = Array.isArray(parsed) ? parsed : [parsed]
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue
      const record = entry as Record<string, unknown>
      const reason = [
        record.reason,
        record.message,
        record.error && typeof record.error === 'object'
          ? (record.error as Record<string, unknown>).message
          : record.error,
      ].find(
        (value): value is string => typeof value === 'string' && value.trim().length > 0,
      )
      if (!reason) continue
      const remediation =
        typeof record.remediation === 'string' ? record.remediation.trim() : ''
      const cleanReason = reason.trim().replace(/\.+$/, '')
      if (!remediation) return `${cleanReason}.`
      const cleanRemediation =
        remediation.charAt(0).toUpperCase() + remediation.slice(1).replace(/\.+$/, '')
      return `${cleanReason}. ${cleanRemediation}.`
    }
  } catch {
    return null
  }
  return null
}

/** Extract user-facing reason/remediation from ECC JSON without leaking the raw CLI command line. */
export function formatMaterializationError(error: unknown, step: string): Error {
  if (error instanceof Error && error.name === 'AbortError') return error
  if (error && typeof error === 'object') {
    const candidate = error as { stdout?: unknown; stderr?: unknown }
    const detail =
      readStructuredErrorDetail(candidate.stdout) ??
      readStructuredErrorDetail(candidate.stderr)
    if (detail) return new Error(detail)
  }
  if (error instanceof Error) {
    if (/^Command failed:/i.test(error.message)) {
      return new Error(`Failed to materialize geometry for step ${step}.`)
    }
    return error
  }
  return new Error(`Failed to materialize geometry for step ${step}.`)
}
