import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { ProjectManifest } from '@ecos-studio/shared'
import { openRegularFile, readBoundedHandle } from './boundedFileRead'
import { canonicalPdkFamilyId } from './ics55Pdk'
import { isPathWithinRoot, resolveManifestWorkspacePath } from './pathScope'
import {
  locateWorkspaceParametersFile,
  parseWorkspaceParametersText,
} from './workspaceParametersFile'

export function assertForkRoot(expected: string | undefined, actual: string | undefined) {
  if (expected && expected !== actual)
    throw new Error('PDK Installation does not match the source workspace PDK root')
}

async function readSourceFile(workspace: string, path: string) {
  if (!isPathWithinRoot(path, workspace) || (await realpath(path)) !== path)
    throw new Error('Invalid source workspace PDK configuration path')
  const file = await openRegularFile(path)
  try {
    const { bytes } = await readBoundedHandle(file, 4 * 1024 * 1024)
    if (!bytes) throw new Error('Source workspace PDK configuration is too large')
    return bytes.toString('utf8')
  } finally {
    await file.close()
  }
}

// ECC derives by copying the workspace and loading its parameters. The create
// request's PDK binding cannot change the root used by that copy.
export async function forkSourcePdkRoot(
  manifest: ProjectManifest,
  workspaceId: string,
  familyId: string,
): Promise<string | undefined> {
  const entry = manifest.workspaces.find((item) => item.workspace_id === workspaceId)
  if (!entry) throw new Error('Source workspace is not declared by the project')
  const project = await realpath(manifest.root_path)
  const workspace = await resolveManifestWorkspacePath(project, entry.workspace_path)
  const location = await locateWorkspaceParametersFile(workspace)
  const params = parseWorkspaceParametersText(
    await readSourceFile(workspace, location.path),
    location.format,
    workspace,
  )
  let root = params.pdk_root
  let family = params.pdk
  if (params.pdk_config) {
    if (typeof params.pdk_config !== 'string')
      throw new Error('Invalid source workspace PDK config')
    const config: unknown = JSON.parse(await readSourceFile(workspace, params.pdk_config))
    if (!config || typeof config !== 'object' || Array.isArray(config))
      throw new Error('Invalid source workspace PDK config')
    if ('root' in config && config.root) root = config.root
    if ('name' in config && config.name) family = config.name
  }
  if (family && (typeof family !== 'string' || canonicalPdkFamilyId(family) !== familyId))
    throw new Error('Source workspace PDK family does not match the requirement')
  if (root == null || root === '') return
  if (typeof root !== 'string') throw new Error('Invalid source workspace PDK root')
  // ECC runs workspace derive with the project as its working directory.
  const path = root.trim().replace(/^~(?=\/)/, homedir())
  const canonical = await realpath(isAbsolute(path) ? path : join(project, path)).catch(
    () => null,
  )
  if (!canonical || !(await stat(canonical)).isDirectory())
    throw new Error('Source workspace PDK root is missing or unavailable')
  return canonical
}
