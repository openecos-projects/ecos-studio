import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, parse, relative, sep } from 'node:path'

export function isRelativePathOutsideRoot(relativePath: string): boolean {
  return relativePath === '..' || relativePath.startsWith(`..${sep}`)
}

export function isPathWithinRoot(candidatePath: string, rootPath: string): boolean {
  const relativePath = relative(rootPath, candidatePath)
  return (
    relativePath === '' ||
    (!isRelativePathOutsideRoot(relativePath) && !isAbsolute(relativePath))
  )
}
// ECC follows symlinks before interpreting "..", even for future workspaces.
export async function resolveWorkspaceFilesystemPath(
  projectRoot: string,
  declared: string,
): Promise<string> {
  const raw = isAbsolute(declared) ? declared : projectRoot + sep + declared
  const existing = await realpath(raw).catch(() => null)
  if (existing) return existing

  let current = parse(raw).root
  const segments = raw.slice(current.length).split(sep === '/' ? '/' : /[\\/]/)
  for (const segment of segments) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      current = dirname(current)
      continue
    }
    const next = join(current, segment)
    current = await realpath(next).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return next
      throw error
    })
  }
  return current
}

/** The presentation manifest expands project-relative declarations to absolute paths. */
export async function resolveManifestWorkspacePath(
  projectRoot: string,
  declared: string,
) {
  const local = !isAbsolute(declared) || isPathWithinRoot(declared, projectRoot)
  const workspace = await resolveWorkspaceFilesystemPath(projectRoot, declared)
  if (local && !isPathWithinRoot(workspace, projectRoot)) {
    throw new Error(
      'Project read root manifest contains a relative workspace path escape',
    )
  }
  if (
    isPathWithinRoot(projectRoot, workspace) ||
    relative(workspace, join(projectRoot, 'runs')) === ''
  ) {
    throw new Error('Project read root manifest contains a protected workspace path')
  }
  return workspace
}
