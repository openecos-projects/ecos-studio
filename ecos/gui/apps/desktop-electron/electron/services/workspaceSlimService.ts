import { createHash } from 'node:crypto'
import { lstat, readdir, unlink } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type {
  ProjectManifest,
  WorkspaceSlimPreview,
  WorkspaceSlimResult,
} from '@ecos-studio/shared'
import {
  readProjectManifest,
  readWorkspaceFlowFile,
  workspaceEntryForDirectory,
} from './eccCli/persistedState'
import {
  withWorkspaceConfigurationLock,
  workspaceLockPaths,
} from './eccCli/workspaceReadLock'
import { missing, withSourceDirectory, workspaceRelativePath } from './studioSourcesJail'
import { studioMetaService } from './studioMetaService'
import { isWorkspaceStepDirectory } from './workspaceStepDirectory'

interface SlimScope {
  projectRoot: string
  currentDirectory: string
  isActive: (directory: string) => boolean
}

const busy = /^(?:active|running|ongoing|in[ _-]progress|queued|starting|cancelling)$/i
const protectedName =
  /^(?:config|home|origin|log|rtl|src|sources?|reports?)$|receipt|preview|thumbnail|summary|timing|area[._-]/i
const heavyOutput = /\.(?:odb|def|gds|oas|spef)(?:\.gz)?$/i
// Never infer that an unknown file is disposable merely from its parent directory.
const cacheFile =
  /^(?:cache|restart|geometry\.manifest)$|\.(?:bin|cache|tmp|db|dat|o|obj|dcp|vcd|fst|saif|sdf|geom|chunk)(?:\.gz)?$/i

function candidateDirectory(manifest: ProjectManifest, id: string, scope: SlimScope) {
  const matches = manifest.workspaces.filter((w) => w.workspace_id === id)
  const entry = matches[0]
  if (
    !id ||
    matches.length !== 1 ||
    manifest.project_type !== 'backend' ||
    manifest.runtime_process_issues?.length ||
    manifest.runtime_processes?.[id] ||
    manifest.qor_baseline?.workspace_id === id ||
    busy.test(entry.status?.trim()) ||
    !workspaceEntryForDirectory(manifest, scope.currentDirectory)
  )
    throw Error('Unavailable workspace')
  const path = workspaceRelativePath(scope.projectRoot, entry.workspace_path)
  const directory = join(scope.projectRoot, path)
  if (
    directory === resolve(scope.currentDirectory) ||
    scope.isActive(directory) ||
    manifest.workspaces.some(
      (other) =>
        other !== entry &&
        (resolve(other.workspace_path) === directory ||
          resolve(other.workspace_path).startsWith(directory + '/') ||
          directory.startsWith(resolve(other.workspace_path) + '/')),
    )
  )
    throw Error('Active or overlapping workspace')
  return directory
}

export async function slimCandidates(manifest: ProjectManifest, scope: SlimScope) {
  const { workspaceAnnotations } = await studioMetaService.read(scope.projectRoot)
  return manifest.workspaces.flatMap((entry) => {
    if (workspaceAnnotations[entry.workspace_id]?.pinned) return []
    try {
      candidateDirectory(manifest, entry.workspace_id, scope)
      return [{ id: entry.workspace_id, name: entry.name || entry.workspace_id }]
    } catch {
      return []
    }
  })
}

function intermediate(path: string, steps: Set<string>) {
  const parts = path.split('/')
  const [step, folder, sub] = parts
  const name = parts.at(-1)!
  if (
    !steps.has(step) ||
    parts.length < 3 ||
    /^(?:origin|config|home|log|src|rtl|sources?|reports?)$/i.test(step) ||
    parts.slice(1).some((part) => protectedName.test(part))
  )
    return false
  if (folder === 'output' && parts.length === 3) return heavyOutput.test(name)
  return (
    (folder === 'tmp' ||
      folder === 'work' ||
      (folder === 'output' && sub === 'geometry' && parts.length > 3)) &&
    (heavyOutput.test(name) || cacheFile.test(name))
  )
}

async function identify(path: string) {
  const info = await lstat(path, { bigint: true })
  return info.isFile() && info.nlink === 1n
    ? { size: Number(info.size), identity: [info.dev, info.ino, info.ctimeNs].join(':') }
    : null
}

async function inventory(directory: string) {
  const flow = await withSourceDirectory(join(directory, 'home'), async (home) => {
    const entries = await readdir(home)
    if (entries.some((name) => name.startsWith('.workspace-configuration-backup')))
      throw Error('Workspace configuration transaction is active')
    return readWorkspaceFlowFile(join(home, 'flow.json'))
  })
  if (flow.steps.some((step) => busy.test(step.state.trim())))
    throw Error('Workspace flow is running')
  const steps = new Set(
    flow.steps
      .map((step) => step.directory ?? step.name)
      .filter(isWorkspaceStepDirectory),
  )
  const preservedFiles: string[] = []
  const targets: { path: string; size: number; identity: string }[] = []
  let reclaimableBytes = 0
  const pending = ['']
  while (pending.length) {
    const parent = pending.pop()!
    await withSourceDirectory(join(directory, parent), async (pinned, verify) => {
      for (const entry of await readdir(pinned, { withFileTypes: true })) {
        const path = join(parent, entry.name)
        if (entry.isDirectory()) {
          pending.push(path)
          continue
        }
        if (!entry.isFile()) continue
        const file =
          intermediate(path, steps) && (await identify(join(pinned, entry.name)))
        if (!file) preservedFiles.push(path)
        else {
          targets.push({ path, ...file })
          reclaimableBytes += file.size
        }
      }
      await verify()
    })
  }
  targets.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const previewId = createHash('sha256')
    .update(JSON.stringify([directory, targets]))
    .digest('hex')
  return { targets, preservedFiles, reclaimableBytes, previewId }
}

async function locked<T>(
  scope: SlimScope,
  id: string,
  operation: (directory: string, check: () => void) => Promise<T>,
) {
  const load = async () =>
    candidateDirectory(await readProjectManifest(scope.projectRoot), id, scope)
  const directory = await load()
  return studioMetaService.withUnpinnedWorkspace(scope.projectRoot, id, () =>
    withSourceDirectory(directory, async (_, verify) => {
      const { workspaceLock, configurationLock } = workspaceLockPaths(directory)
      for (const path of [workspaceLock, configurationLock]) {
        const info = await lstat(path).catch((error) => {
          if (!missing(error)) throw error
        })
        if (info && (!info.isFile() || info.nlink !== 1))
          throw Error('Unsafe workspace lock')
      }
      return withWorkspaceConfigurationLock(
        directory,
        async (resolved) => {
          await verify()
          if (resolved !== directory || (await load()) !== directory)
            throw Error('Workspace changed')
          return operation(directory, () => {
            if (scope.isActive(directory)) throw Error('Active workspace')
          })
        },
        'exclusive',
        { timeoutSeconds: 0 },
      )
    }),
  )
}

export async function previewSlim(
  scope: SlimScope,
  id: string,
): Promise<WorkspaceSlimPreview> {
  return locked(scope, id, async (directory, check) => {
    const { targets, previewId, reclaimableBytes, preservedFiles } =
      await inventory(directory)
    check()
    return {
      previewId,
      reclaimableBytes,
      targetPaths: targets.map((file) => file.path),
      preservedSummary: { files: preservedFiles.length },
    }
  })
}

export async function slimIntermediates(
  scope: SlimScope,
  id: string,
  previewId: string,
): Promise<WorkspaceSlimResult> {
  return locked(scope, id, async (directory, check) => {
    const scan = await inventory(directory)
    if (scan.previewId !== previewId) throw Error('Workspace changed since preview')
    let freedBytes = 0
    const parents = Map.groupBy(scan.targets, (file) => dirname(file.path))
    for (const [relative, files] of parents) {
      await withSourceDirectory(join(directory, relative), async (parent, verify) => {
        for (const file of files) {
          const path = join(parent, basename(file.path))
          await verify()
          if ((await identify(path))?.identity !== file.identity)
            throw Error('Intermediate changed')
          check()
          await unlink(path)
          freedBytes += file.size
        }
      })
    }
    return { freedBytes, preservedFiles: scan.preservedFiles }
  })
}
