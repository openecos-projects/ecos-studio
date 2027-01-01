import { readdir } from 'node:fs/promises'
import { basename, dirname, join, normalize } from 'node:path'
import type {
  ChipViewerOpenRequest,
  ChipViewerSnapshotPaths,
  WorkspaceStepInfoResult,
} from '@ecos-studio/shared'
import {
  findEccdbDomains,
  findEccdbSnapshot,
  resolveSnapshotFile,
  validateEccdbSnapshot,
} from '../eccdbSnapshotReader'
import { isPathWithinRoot } from '../pathScope'
import {
  assertContainedPath,
  findInvalidSnapshotManifest,
  parseGeometryManifestText,
  resolveManifestPath,
} from './chipViewerManifest'

const DEF_VIEW_STEP = 'defview'

export interface SnapshotInputs {
  antennaDataPath?: string
  antennaStatisPath?: string
  dbPath: string
  defPath: string
  drcDataPath?: string
  drcStatisPath?: string
  editCommandDirectory: string
  editResultDirectory: string
  gdsPath: string
  imagePath: string
  lvsDataPath?: string
  outputDirectory: string
  declaredEccdb?: string
  manifestPath: string
  mapRootPath?: string
  viewStep?: string
  staFeatureDirPath?: string
  workspaceStepDirectory: string
}

async function hasStepMapData(directory: string): Promise<boolean> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  return entries.some((entry) =>
    entry.isDirectory()
      ? entry.name.toLowerCase().endsWith('_map')
      : entry.isFile() &&
        (['ir_drop.json', 'layout.csv', 'layout.glayout'].includes(entry.name) ||
          entry.name.toLowerCase().endsWith('.gdisplay')),
  )
}

function readStringInfo(result: WorkspaceStepInfoResult, key: string): string | null {
  const value = result.info[key]
  return typeof value === 'string' && value.length > 0 ? value : null
}

function workspaceStepDetails(result: WorkspaceStepInfoResult): string {
  const details = [
    ...result.message,
    ...(result.missing.length > 0 ? [`Missing: ${result.missing.join(', ')}`] : []),
  ]
  return details.length > 0 ? ` ${details.join(' ')}` : ''
}

function stripStepNumberPrefix(value: string): string {
  return value.replace(/^\d+_/, '')
}

function isDrcWorkspaceStep(
  step: string,
  stepLabel: string,
  stepDirectory: string,
): boolean {
  const candidates = [step, stepLabel, basename(stepDirectory)]
  return candidates.some((candidate) => {
    const normalized = stripStepNumberPrefix(candidate).toLowerCase()
    return (
      normalized === 'drc' || normalized === 'drc_ecc' || normalized.startsWith('drc_')
    )
  })
}

function isLvsWorkspaceStep(
  step: string,
  stepLabel: string,
  stepDirectory: string,
): boolean {
  const candidates = [step, stepLabel, basename(stepDirectory)]
  return candidates.some((candidate) => {
    const normalized = stripStepNumberPrefix(candidate).toLowerCase()
    return (
      normalized === 'lvs' || normalized === 'lvs_ecc' || normalized.startsWith('lvs_')
    )
  })
}

function isStaWorkspaceStep(
  step: string,
  stepLabel: string,
  stepDirectory: string,
): boolean {
  const candidates = [step, stepLabel, basename(stepDirectory)]
  return candidates.some((candidate) => {
    const normalized = stripStepNumberPrefix(candidate).toLowerCase()
    return (
      normalized === 'sta' || normalized === 'sta_ecc' || normalized.startsWith('sta_')
    )
  })
}

function isAntennaWorkspaceStep(
  step: string,
  stepLabel: string,
  stepDirectory: string,
): boolean {
  return [step, stepLabel, basename(stepDirectory)].some((candidate) => {
    const normalized = stripStepNumberPrefix(candidate.trim().toLowerCase())
      .replace(/_ecc$/, '')
      .replace(/[\s_]/g, '')
    return normalized === 'antennacheck' || normalized === 'antenna'
  })
}

export function isDefViewStep(step: unknown): boolean {
  return typeof step === 'string' && step.trim().toLowerCase() === DEF_VIEW_STEP
}

type ChipViewerMode = NonNullable<ChipViewerOpenRequest['mode']>

interface SnapshotResolverOptions {
  resolveStepInfo(step: string, workspacePath?: string): Promise<WorkspaceStepInfoResult>
  fileExists(path: string): boolean
  readTextFile(path: string): Promise<string>
  realPath(path: string): Promise<string>
}

interface EccdbInputs extends SnapshotInputs {
  eccdbPath: string
  eccdbDomains?: [string, string, string]
  geometryCompanion?: string
}

export function snapshotPaths(inputs: EccdbInputs): ChipViewerSnapshotPaths {
  return {
    manifest: inputs.eccdbPath,
    geometry_companion: inputs.geometryCompanion,
    drc_data: inputs.drcDataPath,
    drc_statis: inputs.drcStatisPath,
    antenna_data: inputs.antennaDataPath,
    antenna_statis: inputs.antennaStatisPath,
    lvs_data: inputs.lvsDataPath,
    sta_feature_dir: inputs.staFeatureDirPath,
    map_root: inputs.mapRootPath,
  }
}

export class ChipViewerSnapshotResolver {
  constructor(private readonly options: SnapshotResolverOptions) {}

  findInvalidSnapshotManifest(
    manifest: string,
    requireDrc = false,
  ): Promise<string | null> {
    return findInvalidSnapshotManifest(manifest, this.options, requireDrc)
  }

  async resolveEccdb(
    projectPath: string,
    step: string,
    fixedScope = false,
  ): Promise<EccdbInputs> {
    const snapshot = await this.findEccdb(projectPath, step, fixedScope)
    if (!snapshot) {
      throw new Error(
        isDefViewStep(step)
          ? 'No authoritative ECCDB design is available for DEF View. Run DEF View again.'
          : `Workspace step ${step} has no authoritative ECCDB design. Run this step again to generate layout data before opening Chip Viewer.`,
      )
    }
    return snapshot
  }

  // Only an absent snapshot permits a legacy fallback. Scope and format errors propagate.
  async findEccdb(
    projectPath: string,
    step: string,
    fixedScope: boolean,
  ): Promise<EccdbInputs | undefined> {
    const inputs = isDefViewStep(step)
      ? this.resolveDefViewSnapshotInputs(projectPath)
      : await this.resolveSnapshotInputs(projectPath, step, 'eccdb', fixedScope)
    const { workspaceStepDirectory, manifestPath } = inputs
    const eccdbPath = await findEccdbSnapshot(
      inputs.outputDirectory,
      projectPath,
      inputs.declaredEccdb,
    )
    if (!eccdbPath) return undefined
    const result: EccdbInputs = { ...inputs, eccdbPath }
    let hasDrc = false
    try {
      result.eccdbDomains = await findEccdbDomains(eccdbPath, projectPath)
      if (!result.eccdbDomains) hasDrc = (await validateEccdbSnapshot(eccdbPath)).hasDrc
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(
        `No saved layout data is available for ${step}: ${reason}. Run this step again to generate layout data before opening Chip Viewer.`,
      )
    }
    if (this.options.fileExists(manifestPath))
      result.geometryCompanion = await resolveSnapshotFile(manifestPath, projectPath)
    if (!hasDrc && isDrcWorkspaceStep(step, step, workspaceStepDirectory)) {
      const sidecar = join(workspaceStepDirectory, 'feature', 'drc.step.json')
      if (this.options.fileExists(sidecar))
        result.drcDataPath = await resolveSnapshotFile(sidecar, projectPath)
    }
    return result
  }

  // Legacy Copilot macro inventory uses the versioned geometry projection and DEF.
  async resolveSaved(
    projectPath: string,
    step: string,
    mode: ChipViewerMode,
    fixedScope = false,
  ): Promise<SnapshotInputs> {
    const inputs = isDefViewStep(step)
      ? this.resolveDefViewSnapshotInputs(projectPath)
      : await this.resolveSnapshotInputs(projectPath, step, mode, fixedScope)
    const drc = isDrcWorkspaceStep(step, step, inputs.workspaceStepDirectory)
    await this.requireSavedGeometry(inputs, step, projectPath, drc)
    if (drc) {
      const manifest = parseGeometryManifestText(
        await this.options.readTextFile(inputs.manifestPath),
      )
      const drcFile = manifest.get('drc')
      if (drcFile)
        inputs.drcDataPath = await resolveManifestPath(
          inputs.manifestPath,
          drcFile,
          this.options.realPath,
        )
    }
    return inputs
  }

  async sameManifest(first: string, second: string): Promise<boolean> {
    const canonical = (path: string) =>
      this.options.realPath(path).catch(() => normalize(path))
    const [firstPath, secondPath] = await Promise.all([
      canonical(first),
      canonical(second),
    ])
    return firstPath === secondPath
  }

  private async resolveSnapshotInputs(
    projectPath: string,
    step: string,
    mode: ChipViewerMode | 'eccdb',
    fixedScope = false,
  ): Promise<SnapshotInputs> {
    const layoutInfo = await this.options.resolveStepInfo(
      step,
      fixedScope ? projectPath : undefined,
    )
    const dbPath = readStringInfo(layoutInfo, 'db')
    const defPath = readStringInfo(layoutInfo, 'def')
    const gdsPath = readStringInfo(layoutInfo, 'gds')
    const imagePath = readStringInfo(layoutInfo, 'image')
    const stepLabel = layoutInfo.step || step
    if (layoutInfo.response === 'error') {
      throw new Error(
        `Workspace step ${stepLabel} layout resources are unavailable.${workspaceStepDetails(layoutInfo)}`,
      )
    }
    const declaredManifest = readStringInfo(layoutInfo, 'geometryManifest')
    const outputFile = defPath || imagePath || gdsPath || dbPath
    const declaredEccdb = declaredManifest?.toLowerCase().endsWith('.edb')
      ? declaredManifest
      : undefined
    const manifestPath = declaredEccdb
      ? join(dirname(declaredEccdb), 'geometry', 'geometry.manifest')
      : declaredManifest ||
        (outputFile && join(dirname(outputFile), 'geometry', 'geometry.manifest'))
    if (manifestPath) {
      await assertContainedPath(
        projectPath,
        manifestPath,
        this.options.realPath,
        'Geometry manifest',
      )
    }
    const viewManifest =
      (mode === 'view' || mode === 'eccdb') &&
      manifestPath &&
      this.options.fileExists(manifestPath)
        ? manifestPath
        : null

    if (mode !== 'eccdb') {
      if (
        layoutInfo.response === 'missing' &&
        !viewManifest &&
        (!defPath || layoutInfo.missing.includes(defPath))
      ) {
        throw new Error(
          `Workspace step ${stepLabel} layout resources are missing.${workspaceStepDetails(layoutInfo)}`,
        )
      }

      if (!defPath && !viewManifest) {
        throw new Error(`Workspace step ${step} does not expose an output DEF.`)
      }
      if (!dbPath && !viewManifest) {
        throw new Error(`Workspace step ${step} does not expose an output DB path.`)
      }
      if (!gdsPath && !viewManifest) {
        throw new Error(`Workspace step ${step} does not expose an output GDS path.`)
      }
      if (!imagePath && !viewManifest) {
        throw new Error(`Workspace step ${step} does not expose an output image path.`)
      }
    }
    for (const [label, path] of [
      ['DEF', defPath],
      ['DB', dbPath],
      ['GDS', gdsPath],
      ['image', imagePath],
    ] as const) {
      if (path) {
        await assertContainedPath(
          projectPath,
          path,
          this.options.realPath,
          `Workspace step ${label}`,
        )
      }
    }
    if (
      mode !== 'eccdb' &&
      !viewManifest &&
      defPath &&
      !this.options.fileExists(defPath)
    ) {
      throw new Error(`Workspace step DEF does not exist: ${defPath}`)
    }

    const outputDirectory = viewManifest
      ? dirname(dirname(viewManifest))
      : declaredEccdb
        ? dirname(declaredEccdb)
        : outputFile && dirname(outputFile)
    if (!outputDirectory)
      throw new Error(`Workspace step ${step} has no authoritative ECCDB design.`)
    const workspaceStepDirectory = dirname(outputDirectory)
    await assertContainedPath(
      projectPath,
      workspaceStepDirectory,
      this.options.realPath,
      'Workspace step directory',
    )
    // Geometry is atomically replaced by ECC flow step runs. Keep the live
    // command/result transport outside that published artifact tree.
    const editDirectory = join(workspaceStepDirectory, '.chip-viewer', 'layout-edit')
    const drcStatisPath = join(workspaceStepDirectory, 'analysis', 'drc_statis.csv')
    const mapRootPath = join(workspaceStepDirectory, 'feature')
    await assertContainedPath(
      projectPath,
      mapRootPath,
      this.options.realPath,
      'Step feature directory',
    )
    let selectedMapRoot: string | undefined
    if (await hasStepMapData(mapRootPath)) selectedMapRoot = mapRootPath
    else {
      for (const directory of [
        join(outputDirectory, 'geometry', 'ir'),
        join(workspaceStepDirectory, 'report'),
      ]) {
        const path = join(directory, 'ir_drop.json')
        await assertContainedPath(projectPath, path, this.options.realPath, 'IR drop map')
        const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
        if (entries.some((entry) => entry.name === 'ir_drop.json' && entry.isFile())) {
          selectedMapRoot = directory
          break
        }
      }
    }
    let manifestHasDisplayAssets = false
    if (viewManifest && this.options.fileExists(viewManifest)) {
      const manifestRaw = await this.options.readTextFile(viewManifest).catch(() => '')
      if (manifestRaw) {
        const parsedManifest = parseGeometryManifestText(manifestRaw)
        for (const key of parsedManifest.keys()) {
          if (key.startsWith('display.')) {
            manifestHasDisplayAssets = true
            break
          }
        }
      }
    }

    const isAntennaStep = isAntennaWorkspaceStep(step, stepLabel, workspaceStepDirectory)
    const antennaDataPath =
      isAntennaStep && !manifestHasDisplayAssets
        ? ([
            readStringInfo(layoutInfo, 'antenna'),
            join(mapRootPath, 'antenna_check.step.json'),
            join(mapRootPath, 'antennaCheck.step.json'),
          ].find(
            (candidate) =>
              candidate &&
              isPathWithinRoot(candidate, projectPath) &&
              this.options.fileExists(candidate),
          ) ?? undefined)
        : undefined
    const antennaStatisPath = join(
      workspaceStepDirectory,
      'analysis',
      'antenna_statis.csv',
    )
    const isDrcStep = isDrcWorkspaceStep(step, stepLabel, workspaceStepDirectory)
    const lvsDataPath = join(workspaceStepDirectory, 'feature', 'lvs.step.json')
    const isLvsStep = isLvsWorkspaceStep(step, stepLabel, workspaceStepDirectory)
    const staFeatureDirPath = join(workspaceStepDirectory, 'feature')
    const isStaStep = isStaWorkspaceStep(step, stepLabel, workspaceStepDirectory)

    const sidecars = {
      antennaDataPath,
      antennaStatisPath:
        isAntennaStep && this.options.fileExists(antennaStatisPath)
          ? antennaStatisPath
          : undefined,
      drcStatisPath:
        isDrcStep && this.options.fileExists(drcStatisPath) ? drcStatisPath : undefined,
      lvsDataPath:
        isLvsStep && !manifestHasDisplayAssets && this.options.fileExists(lvsDataPath)
          ? lvsDataPath
          : undefined,
      staFeatureDirPath:
        isStaStep &&
        !manifestHasDisplayAssets &&
        this.options.fileExists(staFeatureDirPath)
          ? staFeatureDirPath
          : undefined,
    }
    for (const path of Object.values(sidecars)) {
      if (path)
        await assertContainedPath(
          projectPath,
          path,
          this.options.realPath,
          'Snapshot analysis sidecar',
        )
    }
    return {
      ...sidecars,
      declaredEccdb,
      outputDirectory,
      dbPath: dbPath ?? '',
      defPath: defPath ?? '',
      editCommandDirectory: join(editDirectory, 'commands'),
      editResultDirectory: join(editDirectory, 'results'),
      gdsPath: gdsPath ?? '',
      imagePath: imagePath ?? '',
      manifestPath: manifestPath!,
      mapRootPath: selectedMapRoot,
      workspaceStepDirectory,
    }
  }

  private resolveDefViewSnapshotInputs(projectPath: string): SnapshotInputs {
    const workspaceStepDirectory = join(projectPath, DEF_VIEW_STEP)
    const outputDirectory = join(workspaceStepDirectory, 'output')
    const editDirectory = join(workspaceStepDirectory, '.chip-viewer', 'layout-edit')
    return {
      outputDirectory,
      dbPath: join(outputDirectory, 'defview_db'),
      defPath: join(outputDirectory, 'defview.def'),
      editCommandDirectory: join(editDirectory, 'commands'),
      editResultDirectory: join(editDirectory, 'results'),
      gdsPath: join(outputDirectory, 'defview.gds'),
      imagePath: join(outputDirectory, 'defview.png'),
      manifestPath: join(outputDirectory, 'geometry', 'geometry.manifest'),
      workspaceStepDirectory,
    }
  }

  private async requireSavedGeometry(
    snapshotInputs: SnapshotInputs,
    step: string,
    projectPath: string,
    requireDrc: boolean,
  ): Promise<void> {
    const unavailable = (reason: string): never => {
      throw new Error(
        `No saved layout data is available for ${step}: ${reason}. Run this step again to generate layout data before opening Chip Viewer.`,
      )
    }

    await assertContainedPath(
      projectPath,
      snapshotInputs.manifestPath,
      this.options.realPath,
      'Geometry manifest',
    )
    if (!this.options.fileExists(snapshotInputs.manifestPath)) {
      unavailable('geometry manifest is missing')
    }

    const invalidManifest = await this.findInvalidSnapshotManifest(
      snapshotInputs.manifestPath,
      requireDrc,
    )
    if (invalidManifest) {
      unavailable(invalidManifest)
    }
  }
}
