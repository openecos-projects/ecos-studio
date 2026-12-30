import { normalizeLocalPath, type EccBackgroundOperation } from '@ecos-studio/shared'
import type { ResourceItem } from '@/api/plugin'
import type { Project } from '@/types'

export type DashboardFilter =
  | 'all'
  | 'running'
  | 'issues'
  | 'completed'
  | 'backend'
  | 'frontend'

type RunningOperation = Pick<
  EccBackgroundOperation,
  'workspaceDirectory' | 'workspaceId' | 'state' | 'currentStep' | 'step'
>
export type DashboardResume =
  | { kind: 'running'; title: string; path: string; stepLabel: string; project: Project }
  | { kind: 'current' | 'recent'; project: Project }

export function resolveResumeHero({
  activeOperations,
  currentProject,
  recentProjects,
}: {
  activeOperations: readonly RunningOperation[]
  currentProject?: Project | null
  recentProjects: readonly Project[]
}): DashboardResume | null {
  const operation = activeOperations.find(({ state }) => state === 'running')
  if (operation) {
    const path = operation.workspaceDirectory
    const project = [currentProject, ...recentProjects].find(
      (item) =>
        item &&
        item.workspaceRecognized !== false &&
        normalizeLocalPath(item.path) === normalizeLocalPath(path),
    ) ?? {
      id: operation.workspaceId,
      name:
        normalizeLocalPath(path).split(/[\\/]/).filter(Boolean).pop() ||
        operation.workspaceId,
      path,
      lastOpened: new Date(0),
    }
    return {
      kind: 'running',
      title: project.name,
      path,
      stepLabel: operation.currentStep || operation.step || project.currentStep || '',
      project,
    }
  }
  if (currentProject && currentProject.workspaceRecognized !== false)
    return { kind: 'current', project: currentProject }
  const project = recentProjects.find((item) => item.workspaceRecognized !== false)
  return project ? { kind: 'recent', project } : null
}

export function dashboardHistory(
  projects: readonly Project[],
  resume: DashboardResume | null,
) {
  if (!resume) return projects
  const path = normalizeLocalPath(resume.project.path)
  const history = projects.filter((project) => normalizeLocalPath(project.path) !== path)
  const recent = projects.find((project) => normalizeLocalPath(project.path) === path)
  // The current workspace can be a lightweight shell without a committed status.
  const primary =
    recent && resume.project.status == null && recent.workspaceRecognized !== false
      ? {
          ...resume.project,
          status: recent.status,
          currentStep: resume.project.currentStep ?? recent.currentStep,
        }
      : resume.project
  return [primary, ...history]
}

export type DashboardStatusTone =
  | 'running'
  | 'error'
  | 'completed'
  | 'idle'
  | 'unavailable'
export type DashboardProjectAction = 'view_running' | 'debug_failed' | 'open'

export interface DashboardProjectRow {
  project: Project
  isRunning: boolean
  statusTone: DashboardStatusTone
  action: DashboardProjectAction
}

export function filterDashboardProjects(
  projects: readonly Project[],
  {
    query,
    filter,
    runningPaths,
  }: {
    query: string
    filter: DashboardFilter
    runningPaths: ReadonlySet<string>
  },
): DashboardProjectRow[] {
  const paths = new Set([...runningPaths].map(normalizeLocalPath))
  const tokens = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  return projects.flatMap((project) => {
    const searchable = [project.name, project.path, project.topModule, project.pdk]
      .join(' ')
      .toLowerCase()
    if (!tokens.every((token) => searchable.includes(token))) return []
    const designTool = project.designTool ?? 'backend'
    const available = project.workspaceRecognized !== false
    const isRunning =
      available &&
      (paths.has(normalizeLocalPath(project.path)) ||
        (designTool === 'frontend' && project.status === 'running'))
    const hasIssue = project.status === 'failed' || project.status === 'warning'
    let statusTone: DashboardStatusTone = 'idle'
    let action: DashboardProjectAction = 'open'
    if (!available) statusTone = 'unavailable'
    else if (isRunning) {
      statusTone = 'running'
      action = 'view_running'
    } else if (hasIssue) {
      statusTone = 'error'
      action = 'debug_failed'
    } else if (project.status === 'success') statusTone = 'completed'

    const matches = {
      all: true,
      running: isRunning,
      issues: statusTone === 'error' || statusTone === 'unavailable',
      completed: statusTone === 'completed',
      backend: designTool === 'backend',
      frontend: designTool === 'frontend',
    }
    return matches[filter] ? [{ project, isRunning, statusTone, action }] : []
  })
}

export function summarizeResourceReadiness(
  resources:
    | readonly Pick<ResourceItem, 'status' | 'ecosup_suite' | 'pdk_origin'>[]
    | undefined,
  error?: string | null,
) {
  const counts = { installed: 0, missing: 0, updates: 0, attention: 0 }
  if (error) return { ...counts, status: 'unavailable' as const }
  if (!resources) return { ...counts, status: 'loading' as const }
  for (const { status, ecosup_suite, pdk_origin } of resources) {
    if (ecosup_suite === 'cpu-sim' || pdk_origin === 'ecosup-archived') continue
    if (status === 'installed') counts.installed += 1
    else if (status === 'available' || status === 'missing') counts.missing += 1
    else if (status === 'update_available') counts.updates += 1
    else if (status === 'invalid' || status === 'error') counts.attention += 1
  }
  return {
    ...counts,
    status:
      counts.missing || counts.updates || counts.attention
        ? ('attention' as const)
        : ('ready' as const),
  }
}

export type ResourceReadiness = ReturnType<typeof summarizeResourceReadiness>

export interface DashboardProjectContext {
  projectRoot: string
  projectName?: string
}

export interface DashboardProjectGroup {
  id: string
  name: string
  projectRoot: string | null
  designTool: 'backend' | 'frontend'
  primaryWorkspace: Project
  workspaceCount: number
  workspaces: Project[]
  statusTone: DashboardStatusTone
  action: DashboardProjectAction
  pdk: string | null
  topModule: string | null
  frequency: string | number | null
  completedSteps: number | null
  totalSteps: number | null
  progressPercent: number | null
  currentStep: string | null
  totalRuntime: string | null
}

export function dashboardPathName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() || path
}

export function dashboardProgress(
  completed: number | null | undefined,
  total: number | null | undefined,
): number | null {
  if (!total || total <= 0 || !Number.isFinite(total)) return null
  const count = completed != null && Number.isFinite(completed) ? completed : 0
  return Math.min(100, Math.max(0, Math.round((count / total) * 100)))
}

function uniqueWorkspaceRows(
  projects: readonly Project[],
  runningPaths: ReadonlySet<string>,
) {
  const seen = new Set<string>()
  const unique = projects.filter(({ path }) => {
    const key = normalizeLocalPath(path)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return filterDashboardProjects(unique, { query: '', filter: 'all', runningPaths })
}

export function groupDashboardProjects(
  projects: readonly Project[],
  {
    runningPaths,
    projectContexts,
    limit = 6,
  }: {
    runningPaths: ReadonlySet<string>
    projectContexts?: ReadonlyMap<string, DashboardProjectContext>
    limit?: number
  },
): { groups: DashboardProjectGroup[]; totalProjects: number } {
  const buckets = new Map<string, DashboardProjectRow[]>()
  for (const row of uniqueWorkspaceRows(projects, runningPaths)) {
    const path = normalizeLocalPath(row.project.path)
    const root = projectContexts?.get(path)?.projectRoot
    const key = root ? `project:${root}` : `workspace:${path}`
    const bucket = buckets.get(key)
    if (bucket) bucket.push(row)
    else buckets.set(key, [row])
  }

  const groups = Array.from(buckets.values(), (rows): DashboardProjectGroup => {
    const first = rows[0]!
    const path = normalizeLocalPath(first.project.path)
    const context = projectContexts?.get(path)
    const projectRoot = context?.projectRoot || null
    const { project, statusTone, action } =
      rows.find((row) => row.isRunning) ??
      rows.find((row) => row.statusTone === 'error') ??
      rows.find((row) => row.statusTone !== 'unavailable') ??
      first

    return {
      id: projectRoot ?? path,
      name: projectRoot
        ? context?.projectName || dashboardPathName(projectRoot)
        : first.project.name,
      projectRoot,
      designTool: project.designTool ?? 'backend',
      primaryWorkspace: project,
      workspaceCount: rows.length,
      workspaces: rows.map((row) => row.project),
      statusTone,
      action,
      pdk: project.pdk || null,
      topModule: project.topModule || null,
      frequency: project.frequencyTarget ?? project.frequency ?? null,
      completedSteps: project.completedSteps ?? null,
      totalSteps: project.totalSteps ?? null,
      progressPercent: dashboardProgress(project.completedSteps, project.totalSteps),
      currentStep: project.currentStep || null,
      totalRuntime: project.totalRuntime || null,
    }
  })

  groups.sort(
    (a, b) =>
      Number(b.statusTone === 'running') - Number(a.statusTone === 'running') ||
      b.primaryWorkspace.lastOpened.getTime() - a.primaryWorkspace.lastOpened.getTime(),
  )
  return { groups: groups.slice(0, Math.max(0, limit)), totalProjects: groups.length }
}

export interface DashboardAttentionItem {
  kind: 'running' | 'issue' | 'completed'
  project: Project
  action: DashboardProjectAction
  stepLabel: string
}

interface DashboardActivityInput {
  activeOperations: readonly RunningOperation[]
  recentProjects: readonly Project[]
  runningPaths: ReadonlySet<string>
}

export function buildDashboardAttentionQueue({
  activeOperations,
  recentProjects,
  runningPaths,
  limit = 4,
}: DashboardActivityInput & { limit?: number }): DashboardAttentionItem[] {
  const rows = uniqueWorkspaceRows(recentProjects, runningPaths)
  const projects = new Map(
    rows.map(({ project }) => [normalizeLocalPath(project.path), project]),
  )
  const events = new Map<string, DashboardAttentionItem>()

  function add(item: DashboardAttentionItem): void {
    const path = normalizeLocalPath(item.project.path)
    if (events.size < limit && !events.has(path)) events.set(path, item)
  }

  function addOperation(
    operation: RunningOperation,
    kind: DashboardAttentionItem['kind'],
  ): void {
    const path = operation.workspaceDirectory
    const normalizedPath = normalizeLocalPath(path)
    if (!normalizedPath) return
    const known = projects.get(normalizedPath)
    const project =
      known && known.workspaceRecognized !== false
        ? known
        : {
            id: operation.workspaceId,
            name: dashboardPathName(path) || operation.workspaceId,
            path,
            lastOpened: new Date(0),
          }
    add({
      kind,
      project,
      action:
        kind === 'running' ? 'view_running' : kind === 'issue' ? 'debug_failed' : 'open',
      stepLabel: operation.currentStep || operation.step || project.currentStep || '',
    })
  }

  for (const operation of activeOperations) {
    if (operation.state === 'running') addOperation(operation, 'running')
  }
  for (const { project, isRunning } of rows) {
    if (isRunning) {
      add({
        kind: 'running',
        project,
        action: 'view_running',
        stepLabel: project.currentStep || '',
      })
    }
  }
  // Runtime outcomes are newest first. A retry or cancellation supersedes older failures.
  const latest = new Map<string, RunningOperation>()
  for (const operation of activeOperations) {
    const path = normalizeLocalPath(operation.workspaceDirectory)
    if (!latest.has(path)) latest.set(path, operation)
  }
  for (const [path, operation] of latest) {
    if (operation.state === 'failed' && projects.get(path)?.workspaceRecognized !== false)
      addOperation(operation, 'issue')
  }
  for (const { project, statusTone } of rows) {
    if (project.status === 'failed' && latest.has(normalizeLocalPath(project.path)))
      continue
    if (statusTone === 'error') {
      add({
        kind: 'issue',
        project,
        action: 'debug_failed',
        stepLabel: project.currentStep || '',
      })
    }
  }
  for (const operation of latest.values()) {
    if (operation.state === 'succeeded') addOperation(operation, 'completed')
  }
  return Array.from(events.values())
}

export function summarizeDashboardOverview({
  totalProjects,
  ...activity
}: DashboardActivityInput & { totalProjects: number }) {
  const queue = buildDashboardAttentionQueue({ ...activity, limit: Infinity })
  const counts = { running: 0, issue: 0, completed: 0 }
  const seen = new Set<string>()
  for (const { kind, project } of queue) {
    counts[kind] += 1
    seen.add(normalizeLocalPath(project.path))
  }
  for (const { project, statusTone } of uniqueWorkspaceRows(
    activity.recentProjects,
    activity.runningPaths,
  )) {
    if (statusTone === 'completed' && !seen.has(normalizeLocalPath(project.path)))
      counts.completed += 1
  }
  return {
    projectCount: totalProjects,
    runningCount: counts.running,
    attentionCount: counts.issue,
    completedCount: counts.completed,
  }
}
