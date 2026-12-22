import { ref } from 'vue'
import type { LocationQuery, LocationQueryRaw, RouteLocationRaw } from 'vue-router'
import { normalizeLocalPath } from '@ecos-studio/shared'
import { backgroundTaskIdentityLabel } from '@/components/backgroundTaskIdentity'
import type { WorkspaceConfig } from '@/types'

export interface WorkspaceManagementReturnRoute {
  path: string
  query?: LocationQueryRaw
  params?: Record<string, string | string[]>
}

export interface RememberedActiveWorkspaceRoute {
  workspacePath: string
  path: string
  query?: LocationQueryRaw
  params?: Record<string, string | string[]>
}

export type WorkspaceWizardInitialConfig = Partial<WorkspaceConfig> & {
  managedWorkspaceRoot?: string
  deriveDirectoryFromDesign?: boolean
  lockProjectContext?: boolean
  lockWorkspaceDirectory?: boolean
  reconfigureWorkspace?: boolean
  savedPrimaryClocks?: string
  standaloneWorkspace?: boolean
  suggestedWorkspaceName?: string
}

export interface WorkspaceWizardRequest {
  initialConfig?: WorkspaceWizardInitialConfig
}

export interface WorkspaceCreationRequest {
  targetPath: string
  token: number
}

const managementReturnRoute = ref<WorkspaceManagementReturnRoute | null>(null)
const lastActiveWorkspaceRoute = ref<RememberedActiveWorkspaceRoute | null>(null)
const pendingWorkspaceWizard = ref<WorkspaceWizardRequest | null>(null)
const workspaceCreation = ref<WorkspaceCreationRequest | null>(null)
let workspaceCreationSequence = 0

function cloneQuery(query: LocationQuery | LocationQueryRaw): LocationQueryRaw {
  return Object.fromEntries(
    Object.entries(query).map(([key, value]) => [
      key,
      Array.isArray(value) ? [...value] : value,
    ]),
  )
}

function cloneParams(
  params: Record<string, string | string[]>,
): Record<string, string | string[]> {
  return Object.fromEntries(
    Object.entries(params).map(([key, value]) => [
      key,
      Array.isArray(value) ? [...value] : value,
    ]),
  )
}

function normalizeWorkspaceKey(path: string | null | undefined): string {
  const trimmed = path?.trim() ?? ''
  return trimmed ? normalizeLocalPath(trimmed) : ''
}

function normalizeSlashPath(path: string | null | undefined): string {
  const normalized = (path ?? '').trim().replace(/\\/g, '/')
  if (normalized.endsWith('/') && normalized.length > 1) return normalized.slice(0, -1)
  return normalized
}

export function isActiveWorkspaceRoute(path: string): boolean {
  return /^\/workspace(?:\/|$)/i.test(path) && !/^\/workspace\/projects\/?$/i.test(path)
}

export function formatRetainedWorkspaceLabel(options: {
  workspacePath?: string | null
  fallbackName?: string | null
  owner?: string | null
}): string {
  const workspacePath = normalizeSlashPath(options.workspacePath)
  if (workspacePath) {
    return backgroundTaskIdentityLabel({
      owner: options.owner?.trim() || undefined,
      workspacePath,
    })
  }
  return options.fallbackName?.trim() || ''
}

export function rememberLastActiveWorkspaceRoute(
  route: {
    path: string
    query?: LocationQuery
    params?: Record<string, string | string[]>
  },
  workspacePath: string | null | undefined,
): void {
  const normalizedWorkspacePath = normalizeWorkspaceKey(workspacePath)
  if (!normalizedWorkspacePath || !isActiveWorkspaceRoute(route.path)) return
  lastActiveWorkspaceRoute.value = {
    workspacePath: normalizedWorkspacePath,
    path: route.path,
    query: route.query ? cloneQuery(route.query) : undefined,
    params: route.params ? cloneParams(route.params) : undefined,
  }
}

export function getLastActiveWorkspaceRoute(
  workspacePath: string | null | undefined,
): RouteLocationRaw | null {
  const normalizedWorkspacePath = normalizeWorkspaceKey(workspacePath)
  const remembered = lastActiveWorkspaceRoute.value
  if (!normalizedWorkspacePath || !remembered) return null
  if (remembered.workspacePath !== normalizedWorkspacePath) return null
  return {
    path: remembered.path,
    ...(remembered.query ? { query: cloneQuery(remembered.query) } : {}),
  }
}

export function clearLastActiveWorkspaceRoute(): void {
  lastActiveWorkspaceRoute.value = null
}

export function rememberWorkspaceManagementReturnRoute(route: {
  path: string
  query?: LocationQuery
  params?: Record<string, string | string[]>
}): void {
  if (!isActiveWorkspaceRoute(route.path)) return
  managementReturnRoute.value = {
    path: route.path,
    query: route.query ? cloneQuery(route.query) : undefined,
    params: route.params ? cloneParams(route.params) : undefined,
  }
}

export function consumeWorkspaceManagementReturnRoute(): RouteLocationRaw | null {
  const route = managementReturnRoute.value
  managementReturnRoute.value = null
  return route
}

export function clearWorkspaceManagementReturnRoute(): void {
  managementReturnRoute.value = null
}

export function requestWorkspaceWizard(request: WorkspaceWizardRequest = {}): void {
  pendingWorkspaceWizard.value = request
}

export function consumeWorkspaceWizardRequest(): WorkspaceWizardRequest | null {
  const request = pendingWorkspaceWizard.value
  pendingWorkspaceWizard.value = null
  return request
}

export function useWorkspaceWizardRequest() {
  return pendingWorkspaceWizard
}

export function beginWorkspaceCreation(targetPath: string): number | null {
  if (workspaceCreation.value) return null
  const token = ++workspaceCreationSequence
  workspaceCreation.value = { targetPath, token }
  return token
}

export function finishWorkspaceCreation(token: number): void {
  if (workspaceCreation.value?.token === token) workspaceCreation.value = null
}

export function useWorkspaceCreation() {
  return workspaceCreation
}
