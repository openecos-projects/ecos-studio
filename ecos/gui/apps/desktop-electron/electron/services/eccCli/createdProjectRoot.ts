import { mkdir, readdir, realpath, rm, stat } from 'node:fs/promises'
import { readProjectManifest } from './persistedState'

/** How the Project root looked before `ecc init` created the Project in it. */
export type ProjectRootBeforeInit = 'absent' | 'empty'

export interface CreatedProjectRoot {
  before: ProjectRootBeforeInit
  dev: number
  ino: number
  path: string
}

/**
 * `absent`/`empty` when everything below the root will be written by this
 * creation's `ecc init`; null when the directory already holds files.
 */
export async function projectRootBeforeInit(
  root: string,
): Promise<ProjectRootBeforeInit | null> {
  try {
    return (await readdir(root)).length ? null : 'empty'
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent'
    return null
  }
}

export async function createdProjectRoot(
  before: ProjectRootBeforeInit,
  projectRoot: string,
): Promise<CreatedProjectRoot> {
  const { dev, ino } = await stat(projectRoot)
  return { before, dev, ino, path: projectRoot }
}

/**
 * Undo `ecc init` after a later creation command failed, so a failed create
 * leaves no half-made Project behind. Keeps the directory unless it is still
 * the one init created and its Manifest declares no Workspace. A root that
 * existed empty is left empty.
 */
export async function removeCreatedProjectRoot(
  requestedRoot: string,
  created: CreatedProjectRoot,
): Promise<boolean> {
  if ((await realpath(requestedRoot).catch(() => null)) !== created.path) return false
  const current = await stat(created.path)
  if (current.dev !== created.dev || current.ino !== created.ino) return false
  const manifest = await readProjectManifest(created.path).catch(() => null)
  if (!manifest || manifest.workspaces.length) return false
  await rm(created.path, { force: true, recursive: true })
  if (created.before === 'empty') await mkdir(created.path)
  return true
}
