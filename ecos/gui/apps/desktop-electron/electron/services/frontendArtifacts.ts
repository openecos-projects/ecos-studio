import { readdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import type { FrontendInputs, FrontendRtlProject } from '@ecos-studio/shared'
import { readRegularPreview } from './frontendInputPreview'

/** Only local, registered siblings of the active workspace may be browsed. */
export function validateRtlProject(root: string, project: FrontendRtlProject | null) {
  if (!project) return null
  if (
    project.root !== dirname(root) ||
    !project.workspaces.some((ws) => ws.root === root) ||
    !project.workspaces.every(
      (ws) =>
        dirname(ws.root) === project.root &&
        basename(ws.root) === ws.name &&
        !ws.name.startsWith('.') &&
        resolve(ws.root) === ws.root &&
        typeof ws.revision === 'string' &&
        (!ws.revision || /^[a-f0-9]{40}$/.test(ws.revision)),
    )
  )
    throw new Error('Invalid workspace in RTL project.')
  return project
}

export async function artifactPath(
  inputs: FrontendInputs,
  value: unknown,
  reveal = false,
) {
  const project = inputs.project
  if (
    !project ||
    typeof value !== 'string' ||
    resolve(value) !== value ||
    !(
      (reveal && value === project.root) ||
      project.workspaces.some(
        (ws) =>
          value === ws.root ||
          (value.startsWith(ws.root + sep) &&
            !value
              .slice(ws.root.length + 1)
              .split(sep)
              .some((part) => part.startsWith('.'))),
      )
    ) ||
    (await realpath(value)) !== value
  )
    throw new Error('Select a file or directory in a registered workspace.')
  return value
}

export async function listArtifacts(inputs: FrontendInputs, folder: unknown) {
  const dir = await artifactPath(inputs, folder)
  const children = await readdir(dir, { withFileTypes: true })
  if ((await realpath(dir)) !== dir) throw new Error('Workspace directory changed.')
  return children
    .filter(
      (child) => !child.name.startsWith('.') && (child.isDirectory() || child.isFile()),
    )
    .map((entry) => ({
      name: entry.name,
      path: join(dir, entry.name),
      directory: entry.isDirectory(),
    }))
    .sort(
      (a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name),
    )
}

export async function readArtifact(inputs: FrontendInputs, path: unknown) {
  const file = await artifactPath(inputs, path)
  if (!(await stat(file)).isFile()) throw new Error('Select a regular workspace file.')
  return readRegularPreview(file)
}
