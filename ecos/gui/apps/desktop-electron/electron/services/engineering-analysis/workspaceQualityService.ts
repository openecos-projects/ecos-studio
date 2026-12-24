import { isAbsolute, join, resolve } from 'node:path'
import { isProtectedWorkspaceParameter } from '@ecos/ai-core/tuning'
import {
  parseQualityAnalysisCli,
  parseQualityAnalysisRequest,
  parseQualityWorkspaceId,
  qualityAnalysisArgs,
  QUALITY_ANALYSIS_LIMITS,
  validateQualitySelection,
  type QualityAnalysisReport,
  type QualityAnalysisRequest,
  type QualityAnalysisResult,
} from '@ecos-studio/shared'
import { EccCliCommandError, type EccCliProcess } from '../eccCli/cliProcess'
import { readProjectManifest } from '../eccCli/persistedState'
import { isPathWithinRoot } from '../pathScope'
import type { BackendProjectComparisonService } from '../backendProjectComparisonService'
import type { ProjectScopeService } from '../projectScopeService'
import { sourceRoot } from '../studioSourcesJail'
import { requireWindowScopeId } from '../windowScopeContext'
import { isRecord } from './values'

const REPORT_TIMEOUT_MS = 60_000
const MAX_DIAGNOSTIC_BYTES = 64 * 1024
const unavailable = { ok: false, error: 'unavailable' } as const
const invalid = { ok: false, error: 'invalid' } as const
const stale = { ok: false, error: 'stale' } as const

type Scope = NonNullable<ReturnType<ProjectScopeService['managedWorkspaceScope']>>
interface Access extends Scope {
  workspaceId: string
  projectId: string
  workspaces: Map<string, string>
}
interface PendingRead {
  key: string
  grant: AbortSignal
  controller: AbortController
  response: Promise<QualityAnalysisResult>
}

function requestQuery(input: unknown, scope: Scope): QualityAnalysisRequest | null {
  if (
    !isRecord(input) ||
    Object.keys(input).some((key) => key !== 'workspacePath' && key !== 'query') ||
    typeof input.workspacePath !== 'string' ||
    input.workspacePath.length > 4096 ||
    !isAbsolute(input.workspacePath) ||
    input.workspacePath.split('/').includes('..') ||
    resolve(input.workspacePath) !== scope.workspacePath
  )
    return null
  try {
    const query = parseQualityAnalysisRequest(input.query)
    for (const item of query.overrides ?? []) {
      const split = item.indexOf('=')
      const parts = item.slice(0, split).split(':')
      if (
        parts.length > 2 ||
        isProtectedWorkspaceParameter(parts.at(-1)!, item.slice(split + 1))
      )
        return null
    }
    return query
  } catch {
    return null
  }
}

/** Use the persisted manifest directly. Opening or discovering a project via
 * runtime services can invoke legacy migration or reconcile stale operations. */
async function authorize(scope: Scope, compare?: string): Promise<Access | null> {
  const { projectRoot, workspacePath } = scope
  if (
    !isPathWithinRoot(workspacePath, projectRoot) ||
    workspacePath === projectRoot ||
    (await sourceRoot(projectRoot)) !== projectRoot ||
    (await sourceRoot(workspacePath)) !== workspacePath
  )
    return null
  const manifest = await readProjectManifest(projectRoot)
  if (manifest.project_type !== 'backend') return null
  const workspaces = new Map<string, string>()
  const ids = new Set<string>()
  let workspaceId: string | undefined
  for (const entry of manifest.workspaces) {
    if (entry.status === 'archived') continue
    const id = entry.workspace_id
    if (ids.has(id)) return null
    ids.add(id)
    const path = entry.workspace_path
    // ECC report quality only reads direct children named by their manifest ID.
    if (
      path !== join(projectRoot, id) ||
      path === projectRoot ||
      !isPathWithinRoot(path, projectRoot)
    )
      continue
    if (path === workspacePath) {
      if (workspaceId !== undefined) return null
      workspaceId = parseQualityWorkspaceId(id)
    }
    workspaces.set(id, path)
  }
  if (!workspaceId) return null
  if (compare) {
    const path = workspaces.get(compare)
    if (!path || path === workspacePath || (await sourceRoot(path)) !== path) return null
  }
  return { ...scope, workspaceId, projectId: manifest.project_id, workspaces }
}

async function stillAuthorized(
  access: Access,
  report: QualityAnalysisReport,
): Promise<boolean> {
  const current = await authorize(access)
  if (
    !current ||
    access.projectId !== current.projectId ||
    access.workspaceId !== current.workspaceId ||
    report.workspaceId !== current.workspaceId
  )
    return false
  // Reject a replaced sibling or a result referring to a different project.
  // No full scan of old workspaces is needed to validate a bounded response.
  const referenced = new Set<string>()
  for (const { workspaceId, sourceWorkspaceId } of report.history.workspaces) {
    referenced.add(workspaceId)
    if (sourceWorkspaceId !== null) referenced.add(sourceWorkspaceId)
  }
  const checks = await Promise.all(
    [...referenced].map(async (workspaceId) => {
      const path = access.workspaces.get(workspaceId)
      return (
        !!path &&
        path === current.workspaces.get(workspaceId) &&
        (await sourceRoot(path).catch(() => null)) === path
      )
    }),
  )
  return checks.every(Boolean)
}

function failure(error: unknown): QualityAnalysisResult {
  if (!(error instanceof EccCliCommandError)) return unavailable
  if (/No such (?:command|option)\b/.test(error.stderr + error.stdout))
    return { ok: false, error: 'unsupported' }
  if (error.code === 'workspace_busy' || error.code === 'project_busy')
    return { ok: false, error: 'busy' }
  try {
    const result = parseQualityAnalysisCli(JSON.parse(error.stdout))
    return result.ok ? unavailable : result
  } catch {
    return unavailable
  }
}

/** On-demand, per-window reads. Keep only in-flight requests in memory. */
export class WorkspaceQualityService {
  private readonly pending = new Map<number, PendingRead>()

  constructor(
    private readonly cli: Pick<EccCliProcess, 'run'>,
    private readonly scopes: Pick<ProjectScopeService, 'managedWorkspaceScope'>,
    private readonly comparison?: Pick<BackendProjectComparisonService, 'qualityScope'>,
  ) {}

  async read(input: unknown): Promise<QualityAnalysisResult> {
    const windowId = requireWindowScopeId()
    const active = this.scopes.managedWorkspaceScope()
    // A selected Project Hub context permits comparison reads only. The normal
    // manifest, canonical path and report checks apply to both sources.
    const path =
      isRecord(input) && typeof input.workspacePath === 'string'
        ? input.workspacePath
        : ''
    const scope =
      active?.workspacePath === path
        ? active
        : (this.comparison?.qualityScope(windowId, path) ?? active)
    if (!scope) return unavailable
    const query = requestQuery(input, scope)
    if (
      !query ||
      (scope !== active && (query.overrides || query.objectives || query.constraints))
    )
      return invalid
    const key = JSON.stringify([scope.projectRoot, scope.workspacePath, query])
    const previous = this.pending.get(windowId)
    if (previous?.key === key && previous.grant === scope.signal) return previous.response
    previous?.controller.abort()
    const controller = new AbortController()
    const response = this.analyze(scope, query, controller.signal).finally(() => {
      if (this.pending.get(windowId)?.controller === controller)
        this.pending.delete(windowId)
    })
    this.pending.set(windowId, { key, grant: scope.signal, controller, response })
    return response
  }

  private async analyze(
    scope: Scope,
    query: QualityAnalysisRequest,
    signal: AbortSignal,
  ): Promise<QualityAnalysisResult> {
    const deadline = AbortSignal.timeout(REPORT_TIMEOUT_MS)
    const abort = AbortSignal.any([signal, scope.signal, deadline])
    try {
      const access = await authorize(scope, query.compare)
      if (!access) return invalid
      abort.throwIfAborted()
      const args = [
        'report',
        'quality',
        '--project',
        access.projectRoot,
        '--workspace',
        access.workspaceId,
        '--json',
        ...qualityAnalysisArgs(query),
      ]
      const { stdout } = await this.cli.run(args, {
        cwd: access.projectRoot,
        maxStdoutBytes: QUALITY_ANALYSIS_LIMITS.reportBytes,
        maxStderrBytes: MAX_DIAGNOSTIC_BYTES,
        signal: abort,
      })
      abort.throwIfAborted()
      const result = parseQualityAnalysisCli(JSON.parse(stdout))
      if (!result.ok) return result
      const { report } = result
      const issue = validateQualitySelection(
        report,
        access.workspaceId,
        query,
        new Set(access.workspaces.keys()),
      )
      if (issue) return issue === 'stale' ? stale : unavailable
      if (!(await stillAuthorized(access, report))) return stale
      const active = this.scopes.managedWorkspaceScope()
      const current =
        active?.signal === scope.signal
          ? active
          : this.comparison?.qualityScope(requireWindowScopeId(), scope.workspacePath)
      if (
        scope.workspacePath !== current?.workspacePath ||
        scope.projectRoot !== current.projectRoot ||
        scope.signal !== current.signal
      )
        return stale
      abort.throwIfAborted()
      return result
    } catch (error) {
      if (signal.aborted || scope.signal.aborted) return stale
      if (deadline.aborted) return { ok: false, error: 'timeout' }
      return failure(error)
    }
  }
}
