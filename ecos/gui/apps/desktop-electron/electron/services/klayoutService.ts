import { spawn } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import { access, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import type {
  GdsViewerFindStepResult,
  GdsViewerOpenRequest,
  GdsViewerOpenResult,
} from '@ecos-studio/shared'
import { isWorkspaceStepDirectory } from './workspaceStepDirectory'

const SUPPORTED_GDS_EXTENSIONS = ['.gds.gz', '.oas.gz', '.gds2', '.gds', '.oas'] as const

export interface SpawnedViewerProcess {
  once(event: 'spawn', listener: () => void): unknown
  once(event: 'error', listener: (error: Error) => void): unknown
  unref(): unknown
}

export interface KlayoutServiceDependencies {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  spawnProcess?: (executable: string, args: string[]) => SpawnedViewerProcess
}

export function isSupportedGdsPath(filePath: string): boolean {
  const lower = filePath.toLowerCase()
  return SUPPORTED_GDS_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

function normalizeStepToken(step: string): string {
  return step
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
}

async function isExecutableFile(candidate: string): Promise<boolean> {
  try {
    const info = await stat(candidate)
    if (!info.isFile()) return false
    await access(candidate, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

export async function resolveKlayoutExecutable(
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const configured = env.KLAYOUT_BIN?.trim()
  if (configured) {
    if (await isExecutableFile(configured)) {
      return configured
    }
    throw new Error(`KLAYOUT_BIN is not an executable file: ${configured}`)
  }

  const searchPaths = (env.PATH ?? '').split(delimiter).filter(Boolean)
  for (const dir of searchPaths) {
    const candidate = join(dir, 'klayout')
    if (await isExecutableFile(candidate)) {
      return candidate
    }
  }
  throw new Error(
    'KLayout GUI executable was not found. Install KLayout or set KLAYOUT_BIN.',
  )
}

async function resolveStepDirectoryFromFlow(
  workspaceRoot: string,
  step: string,
): Promise<string | null> {
  const targetToken = normalizeStepToken(step)
  if (!targetToken) return null
  try {
    const raw = await readFile(join(workspaceRoot, 'home', 'flow.json'), 'utf8')
    const parsed = JSON.parse(raw) as { steps?: unknown }
    if (Array.isArray(parsed.steps)) {
      for (const entry of parsed.steps) {
        if (!entry || typeof entry !== 'object') continue
        const record = entry as Record<string, unknown>
        const name = typeof record.name === 'string' ? record.name : ''
        const directory = typeof record.directory === 'string' ? record.directory : ''
        if (
          normalizeStepToken(name) === targetToken &&
          directory &&
          isWorkspaceStepDirectory(directory)
        ) {
          return directory
        }
      }
    }
  } catch {
    // Fall back to directory scanning below when flow.json is absent or partial.
  }

  try {
    const entries = await readdir(workspaceRoot, { withFileTypes: true })
    const matching = entries
      .filter((entry) => entry.isDirectory() && isWorkspaceStepDirectory(entry.name))
      .map((entry) => entry.name)
      .filter((name) => {
        const lower = name.toLowerCase()
        return (
          lower === `${targetToken}_ecc` ||
          lower.endsWith(`_${targetToken}_ecc`) ||
          lower.endsWith(`_${targetToken}`) ||
          lower === targetToken
        )
      })
      .sort()
    return matching[0] ?? null
  } catch {
    return null
  }
}

export async function findWorkspaceStepGds(
  workspaceRoot: string,
  step: string,
): Promise<GdsViewerFindStepResult> {
  const stepDirectory = await resolveStepDirectoryFromFlow(workspaceRoot, step)
  if (!stepDirectory) {
    return { gdsPath: null, stepDirectory: null }
  }
  const outputDir = join(workspaceRoot, stepDirectory, 'output')
  let files: string[]
  try {
    const entries = await readdir(outputDir, { withFileTypes: true })
    const candidates = entries.filter(
      (entry) =>
        (entry.isFile() || entry.isSymbolicLink()) && isSupportedGdsPath(entry.name),
    )
    const verified = await Promise.all(
      candidates.map(async (entry) => {
        if (entry.isFile()) return entry.name
        const info = await stat(join(outputDir, entry.name)).catch(() => null)
        return info?.isFile() ? entry.name : null
      }),
    )
    files = verified.filter((name): name is string => Boolean(name)).sort()
  } catch {
    return { gdsPath: null, stepDirectory }
  }
  if (files.length === 0) {
    return { gdsPath: null, stepDirectory }
  }
  const token = normalizeStepToken(step)
  const preferred =
    files.find((name) => name.toLowerCase().endsWith(`_${token}.gds`)) ??
    files.find((name) => name.toLowerCase().endsWith('.gds')) ??
    files[0]!
  return {
    gdsPath: join(outputDir, preferred),
    stepDirectory,
  }
}

async function launchDetachedKlayout(
  executable: string,
  gdsPath: string,
  spawnProcess?: KlayoutServiceDependencies['spawnProcess'],
): Promise<void> {
  const child: SpawnedViewerProcess = spawnProcess
    ? spawnProcess(executable, [gdsPath])
    : spawn(executable, [gdsPath], {
        detached: true,
        stdio: 'ignore',
        shell: false,
      })
  await new Promise<void>((resolveLaunch, rejectLaunch) => {
    let settled = false
    const onError = (error: Error) => {
      if (settled) return
      settled = true
      rejectLaunch(new Error(`Failed to launch KLayout: ${error.message}`))
    }
    const onSpawn = () => {
      if (settled) return
      settled = true
      child.unref()
      resolveLaunch()
    }
    child.once('error', onError)
    child.once('spawn', onSpawn)
  })
}

export async function openGdsInKlayout(
  request: GdsViewerOpenRequest,
  authorizeWorkspaceRoot?: (workspacePath: string) => Promise<string>,
  deps: KlayoutServiceDependencies = {},
): Promise<GdsViewerOpenResult> {
  const env = deps.env ?? process.env
  const platform = deps.platform ?? process.platform

  let candidatePath: string
  if (typeof request.gdsPath === 'string' && request.gdsPath.trim()) {
    const raw = request.gdsPath.trim()
    if (raw.includes('\0') || !isAbsolute(raw)) {
      throw new Error('GDS file path must be an absolute path.')
    }
    if (!isSupportedGdsPath(raw)) {
      throw new Error(
        'Selected file is not a supported GDS/OASIS layout (.gds, .gds.gz, .gds2, .oas, .oas.gz).',
      )
    }
    candidatePath = resolve(raw)
  } else if (
    typeof request.workspacePath === 'string' &&
    request.workspacePath.trim() &&
    typeof request.step === 'string' &&
    request.step.trim()
  ) {
    const root = authorizeWorkspaceRoot
      ? await authorizeWorkspaceRoot(request.workspacePath)
      : resolve(request.workspacePath)
    const found = await findWorkspaceStepGds(root, request.step)
    if (!found.gdsPath) {
      throw new Error(
        `No GDS output file was found for step "${request.step}" in this Workspace.`,
      )
    }
    candidatePath = found.gdsPath
  } else {
    throw new Error('Provide either a GDS file path or a workspace step to open.')
  }

  let resolvedPath: string
  try {
    resolvedPath = await realpath(candidatePath)
    const info = await stat(resolvedPath)
    if (!info.isFile()) {
      throw new Error(`GDS path is not a regular file: ${candidatePath}`)
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('GDS path is not')) {
      throw error
    }
    throw new Error(`GDS file does not exist or cannot be read: ${candidatePath}`)
  }

  if (
    platform === 'linux' &&
    !env.DISPLAY &&
    !env.WAYLAND_DISPLAY &&
    !env.WAYLAND_SOCKET
  ) {
    throw new Error(
      'No Linux display environment detected (DISPLAY or WAYLAND_DISPLAY is required to open KLayout).',
    )
  }

  const executable = await resolveKlayoutExecutable(env)
  await launchDetachedKlayout(executable, resolvedPath, deps.spawnProcess)
  return { gdsPath: resolvedPath, executable }
}
