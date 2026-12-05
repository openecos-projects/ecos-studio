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
  return [resume.project, ...history]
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
  resources: readonly Pick<ResourceItem, 'status'>[] | undefined,
  error?: string | null,
) {
  const counts = { installed: 0, missing: 0, updates: 0, attention: 0 }
  if (error) return { ...counts, status: 'unavailable' as const }
  if (!resources) return { ...counts, status: 'loading' as const }
  for (const { status } of resources) {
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
