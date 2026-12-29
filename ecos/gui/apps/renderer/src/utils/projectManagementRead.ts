import { getDesktopApi } from '@/platform/desktop'
import {
  normalizeLocalPath,
  type DesktopFrontendWorkspaceTextsResult,
  type DesktopProjectManagementWorkspaceImportResult,
  type ProjectManifest,
} from '@ecos-studio/shared'

function projectManagementApi() {
  const api = getDesktopApi().projectManagement
  if (!api) {
    throw new Error('Project management reads are unavailable in this desktop build.')
  }
  return api
}

export async function readProjectManagementManifest(
  projectRoot: string,
): Promise<ProjectManifest | null> {
  return await projectManagementApi().readManifest(projectRoot)
}

export async function readProjectManagementWorkspaceTexts(
  projectRoot: string,
  workspacePath: string,
  paths: string[],
): Promise<DesktopFrontendWorkspaceTextsResult> {
  return await projectManagementApi().readFrontendWorkspaceTexts({
    projectRoot,
    workspacePath,
    paths,
  })
}

const DISCOVERY_TTL_MS = 1000
const discoveries = new Map<
  string,
  { request: Promise<ProjectManifest | null>; expires: number }
>()

export function invalidateProjectDiscovery(): void {
  discoveries.clear()
}

export async function discoverProjectForWorkspace(
  directory: string,
): Promise<ProjectManifest | null> {
  const key = normalizeLocalPath(directory)
  const now = Date.now()
  for (const [path, entry] of discoveries) {
    if (entry.expires <= now) discoveries.delete(path)
  }
  const cached = discoveries.get(key)
  if (cached) return cached.request
  const entry = {
    request: projectManagementApi().discoverProject(directory),
    expires: Infinity,
  }
  discoveries.set(key, entry)
  try {
    const manifest = await entry.request
    entry.expires = Date.now() + DISCOVERY_TTL_MS
    return manifest
  } catch (error) {
    if (discoveries.get(key) === entry) discoveries.delete(key)
    throw error
  }
}

export async function listProjectManagementEntries(
  projectRoot: string,
): Promise<string[]> {
  return await projectManagementApi().listProjectEntries(projectRoot)
}

export async function importProjectManagementWorkspace(
  projectRoot: string,
): Promise<DesktopProjectManagementWorkspaceImportResult> {
  const result = await projectManagementApi().importWorkspace(projectRoot)
  invalidateProjectDiscovery()
  return result
}
