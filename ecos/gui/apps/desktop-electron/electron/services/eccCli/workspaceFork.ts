import { randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, resolve } from 'node:path'
import {
  flowStepNameMatches,
  type EccWorkspaceDeriveRequest,
  type ProjectManifest,
} from '@ecos-studio/shared'
import type { EccCliProcess } from './cliProcess'
import { applyForkEmir } from './workspaceEmir'
import { readPersistedEngineeringSnapshot } from './engineeringSnapshotReader'
import { readProjectManifest, readWorkspaceFlow } from './persistedState'

interface ForkSource {
  directory: string
  projectId: string
  projectRoot: string
  workspaceId: string
}

const FORK_CAUSE = 'workspace.derived'

function matchingEntries(manifest: ProjectManifest, id: string, directory: string) {
  return manifest.workspaces.filter(
    (entry) => entry.workspace_id === id || resolve(entry.workspace_path) === directory,
  )
}

function registeredWorkspace(manifest: ProjectManifest, id: string, directory: string) {
  const [entry, duplicate] = matchingEntries(manifest, id, directory)
  if (
    duplicate ||
    entry?.workspace_id !== id ||
    resolve(entry.workspace_path) !== directory ||
    entry.status === 'archived'
  )
    return undefined
  return entry
}

async function sourceManifest(source: ForkSource) {
  const manifest = await readProjectManifest(source.projectRoot)
  const entry = registeredWorkspace(manifest, source.workspaceId, source.directory)
  if (
    manifest.project_type !== 'backend' ||
    manifest.project_id !== source.projectId ||
    manifest.root_path !== source.projectRoot ||
    !entry
  ) {
    throw new Error('Source Workspace registration changed. Reopen the Workspace.')
  }
  if (entry.status === 'running' || manifest.runtime_processes?.[source.workspaceId]) {
    throw Object.assign(
      new Error('Stop the running flow before forking its Workspace.'),
      {
        code: 'WORKSPACE_BUSY',
      },
    )
  }
  return manifest
}

async function targetExists(manifest: ProjectManifest, id: string, directory: string) {
  if (matchingEntries(manifest, id, directory).length) return true
  try {
    await lstat(directory)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
    throw error
  }
}

export async function forkWorkspace(
  cli: EccCliProcess,
  source: ForkSource,
  request: EccWorkspaceDeriveRequest,
) {
  const { projectRoot, workspaceId } = source
  const directory = resolve(request.targetDirectory)
  const targetId = basename(directory)
  if (
    !isAbsolute(request.directory) ||
    resolve(request.directory) !== source.directory ||
    !workspaceId ||
    workspaceId.startsWith('-') ||
    (await realpath(source.directory)) !== source.directory
  ) {
    throw new Error('Workspace fork source does not match the open Workspace.')
  }
  if (
    !isAbsolute(request.targetDirectory) ||
    dirname(directory) !== projectRoot ||
    targetId === 'runs' ||
    !/^[A-Za-z0-9_][A-Za-z0-9._@+-]*$/.test(targetId)
  ) {
    throw new Error(
      'Workspace fork requires a new Workspace directly under the Project root.',
    )
  }
  if (request.cause !== undefined && request.cause !== FORK_CAUSE) {
    throw new Error('ECC CLI only supports workspace.derived for Workspace forks.')
  }
  const commandId = request.commandId || randomUUID()
  if (!/^[A-Za-z0-9_][A-Za-z0-9._:@+-]*$/.test(commandId)) {
    throw new Error('Invalid Workspace fork command ID.')
  }
  const before = await sourceManifest(source)
  if (await targetExists(before, targetId, directory)) {
    throw new Error('Workspace fork target already exists.')
  }
  const [{ steps }] = await Promise.all([
    readWorkspaceFlow(source.directory),
    readPersistedEngineeringSnapshot(source.directory, workspaceId),
  ])
  const from =
    steps.find((step) => flowStepNameMatches(step.name, request.resetFromStep))?.name ??
    ''
  if (request.resetFromStep !== '' && (!from || from.startsWith('-'))) {
    throw new Error('Workspace fork step is missing from the source flow.')
  }

  try {
    await cli.run(
      [
        'workspace',
        'fork',
        workspaceId,
        targetId,
        '--project',
        projectRoot,
        ...(from ? ['--from', from] : []),
        '--command-id',
        commandId,
        '--no-wait',
        '--plain',
      ],
      { cwd: projectRoot },
    )

    const manifest = await sourceManifest(source)
    const target = registeredWorkspace(manifest, targetId, directory)
    if (
      !target ||
      (await realpath(directory)) !== directory ||
      target.source_workspace_id !== workspaceId ||
      target.branch_from?.source_workspace_id !== workspaceId ||
      (target.branch_from.source_step ?? '') !== from ||
      target.status === 'running' ||
      manifest.runtime_processes?.[targetId]
    ) {
      throw new Error('ECC did not register the expected Workspace fork.')
    }
    const snapshot = await readPersistedEngineeringSnapshot(directory, targetId)
    if (snapshot.workspaceRevision !== 1 || snapshot.cause !== FORK_CAUSE) {
      throw new Error('ECC did not create a fresh Workspace snapshot.')
    }
    if (await applyForkEmir(cli, projectRoot, snapshot, commandId)) {
      return {
        directory,
        manifest,
        snapshot: await readPersistedEngineeringSnapshot(directory, targetId),
      }
    }
    return { directory, manifest, snapshot }
  } catch (cause) {
    // ECC can publish the directory before taking the Project Manifest lock.
    // Never delete or register a path we cannot prove belongs to this command.
    const remaining = await readProjectManifest(projectRoot)
      .then((manifest) => targetExists(manifest, targetId, directory))
      .catch(() => true)
    if (!remaining) throw cause
    const detail = cause instanceof Error ? cause.message : String(cause)
    throw Object.assign(
      new Error(
        `Workspace fork could not be verified. Check ${directory} and the Project Manifest before retrying. ${detail}`,
        { cause },
      ),
      { code: 'WORKSPACE_FORK_INCOMPLETE', targetDirectory: directory },
    )
  }
}
