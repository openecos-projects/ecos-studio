import { existsSync } from 'node:fs'
import { readdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  buildMacroStagingManifest,
  readDefComponents,
  type ReadBinaryFile,
  type SavedMacroPlacementEntry,
} from './chipViewerMacroStaging'
import { parseExportedMacroStaging } from './chipViewerMacroStagingExport'
import {
  EccdbMacroSourceUnavailable,
  readEccdbMacroSource,
  validateEccdbSnapshot,
} from './eccdbSnapshotReader'
import { isPathWithinRoot } from './pathScope'

async function resolveSnapshotFile(path: string, projectPath: string): Promise<string> {
  const [resolved, root] = await Promise.all([realpath(path), realpath(projectPath)])
  if (!isPathWithinRoot(resolved, root)) {
    throw new Error(`Snapshot file is outside the project path: ${path}`)
  }
  if (!(await stat(resolved)).isFile())
    throw new Error(`Snapshot path is not a regular file: ${path}`)
  return resolved
}

export async function resolveEccdbSnapshot(
  projectPath: string,
  outputDirectory: string | null,
  declaredEccdb?: string,
  fileExists: (path: string) => boolean = existsSync,
): Promise<string | undefined> {
  if (declaredEccdb && fileExists(declaredEccdb)) {
    return resolveSnapshotFile(declaredEccdb, projectPath)
  }
  if (!outputDirectory) return undefined

  const resolvedDirectory = await realpath(outputDirectory).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    },
  )
  if (!resolvedDirectory) return undefined
  if (!isPathWithinRoot(resolvedDirectory, await realpath(projectPath))) {
    throw new Error(`Snapshot directory is outside the project path: ${outputDirectory}`)
  }
  const entries = await readdir(resolvedDirectory, { withFileTypes: true })
  const canonical = entries.find((entry) => entry.name === 'design.edb')
  const alternatives = entries.filter(
    (entry) =>
      (entry.isFile() || entry.isSymbolicLink()) &&
      entry.name.toLowerCase().endsWith('.edb'),
  )
  if (!canonical && alternatives.length > 1) {
    throw new Error(
      `Multiple EccDB snapshots found in ${outputDirectory}; expected design.edb`,
    )
  }
  const entry = canonical ?? alternatives[0]
  return entry
    ? resolveSnapshotFile(join(resolvedDirectory, entry.name), projectPath)
    : undefined
}

export async function requireSavedEccdbGeometry(
  eccdbPath: string,
  projectPath: string,
  workspaceStepDirectory: string,
  requireDrc: boolean,
  fileExists: (path: string) => boolean,
  unavailable: (reason: string) => never,
): Promise<string | undefined> {
  const { hasDrc } = await validateEccdbSnapshot(eccdbPath).catch((error: unknown) =>
    unavailable(error instanceof Error ? error.message : String(error)),
  )
  if (!requireDrc || hasDrc) return undefined

  const sidecar = join(workspaceStepDirectory, 'feature', 'drc.step.json')
  if (!fileExists(sidecar)) unavailable('EccDB snapshot is missing DRC data')
  return resolveSnapshotFile(sidecar, projectPath)
}

export async function readEccdbMacroStaging(
  snapshot: {
    eccdbPath?: string
    defPath: string
    manifestPath: string
    workspaceStepDirectory: string
  },
  projectPath: string,
  savedPlacements: readonly SavedMacroPlacementEntry[],
  files: {
    fileExists: (path: string) => boolean
    readBinaryFile: ReadBinaryFile
    readTextFile: (path: string) => Promise<string>
  },
) {
  if (!snapshot.eccdbPath) return undefined

  const readDef = files.fileExists(snapshot.defPath)
    ? async () =>
        readDefComponents(
          await resolveSnapshotFile(snapshot.defPath, projectPath),
          files.readBinaryFile,
        )
    : undefined
  try {
    const source = await readEccdbMacroSource(snapshot.eccdbPath, readDef)
    return {
      defComponents: source.defComponents,
      manifest: buildMacroStagingManifest({ ...source, savedPlacements }),
    }
  } catch (error) {
    if (!(error instanceof EccdbMacroSourceUnavailable)) throw error
    const exportPath = join(
      snapshot.workspaceStepDirectory,
      'output',
      'macro-staging.json',
    )
    if (files.fileExists(exportPath)) {
      return parseExportedMacroStaging(
        await files.readTextFile(await resolveSnapshotFile(exportPath, projectPath)),
        savedPlacements,
      )
    }
    // The caller can still stage macros from a legacy geometry manifest and DEF.
    if (!readDef || !files.fileExists(snapshot.manifestPath)) throw error
    return undefined
  }
}
