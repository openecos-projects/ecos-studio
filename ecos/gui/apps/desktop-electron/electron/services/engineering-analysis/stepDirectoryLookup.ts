import { statSync } from 'node:fs'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  ECC_POST_HARDEN_STEP_DIRECTORIES,
  ECC_STEP_DIRECTORIES,
  resolveEccStepDirectory,
} from '@ecos-studio/shared'
import { findInvalidSnapshotManifest } from '../chipViewer/chipViewerManifest'
import { canMaterialize } from '../chipViewer/chipViewerMaterialize'
import { reconcileFlowDocumentText } from '../flowStepProjection'
import { readSourceText, sourcePath, withSourceDirectory } from '../studioSourcesJail'
import { parseWorkspaceParametersText } from '../workspaceParametersFile'
import { workspaceStepDirectoryName } from '../workspaceResourceService'
import { isWorkspaceStepDirectory } from '../workspaceStepDirectory'
import { fields, label, rows, type Fields } from './values'

const directoryRows = Object.entries({
  ...ECC_STEP_DIRECTORIES,
  ...ECC_POST_HARDEN_STEP_DIRECTORIES,
})

const MAX_ARTIFACT_BYTES = 8 * 1024 * 1024

/**
 * Parse `home/flow.json` and reconcile per-step `state.json` projections when
 * `step_results_digest` matches ECC's canonical digest (`apply_step_results`).
 */
async function readReconciledFlow(
  root: string,
): Promise<{ schemaVersion: number | null; steps: Fields[] }> {
  const raw = await readText(root, 'home/flow.json')
  if (!raw) return { schemaVersion: null, steps: [] }
  const reconciled = await reconcileFlowDocumentText(raw, async (dir) => {
    const stored = await readJson(root, `${dir}/state.json`)
    return Object.keys(stored).length ? stored : null
  })
  if (!reconciled) return { schemaVersion: null, steps: [] }
  const flow = fields(reconciled)
  const schemaVersion =
    typeof flow.schema_version === 'number' ? flow.schema_version : null
  return { schemaVersion, steps: rows(flow.steps) }
}

// Pin the parent and reject links at every level, including paths from flow.json
// and corner names. A missing, oversized or concurrently replaced file is optional.
async function readText(root: string, relative: string): Promise<string | null> {
  try {
    const path = join(root, sourcePath(relative))
    return await withSourceDirectory(dirname(path), async (directory, verify) => {
      const file = await readSourceText(
        join(directory, basename(path)),
        MAX_ARTIFACT_BYTES,
        verify,
      )
      return file.content
    })
  } catch {
    return null
  }
}

async function readJson(root: string, relative: string): Promise<Fields> {
  const text = await readText(root, relative)
  if (!text) return {}
  try {
    return fields(JSON.parse(text))
  } catch {
    return {}
  }
}

async function entries(directory: string) {
  return withSourceDirectory(directory, (path) =>
    readdir(path, { withFileTypes: true }),
  ).catch(() => [])
}

export class StepFiles {
  constructor(
    private readonly root: string,
    readonly id: string | null,
    readonly state: string | null,
    private readonly stems: string[],
    private readonly stepName: string = stems[0] ?? '',
    private readonly design: string | null = null,
    private readonly resolvableInLedger: boolean = true,
  ) {}

  async json(relative: string): Promise<Fields> {
    return this.id ? readJson(this.root, this.id + '/' + relative) : {}
  }

  /**
   * True when Chip Viewer can open this step's layout either directly via a
   * valid `output/geometry/geometry.manifest` (same validation as Chip Viewer)
   * or via `canMaterialize` on the step's declared DEF / headless marker.
   * Requires a matching ledger entry because WorkspaceResourceService resolves
   * Chip Viewer targets exclusively from the active flow ledger.
   */
  async hasLayout(): Promise<boolean> {
    if (!this.id || !this.resolvableInLedger) return false
    const isRegularFile = (path: string): boolean => {
      try {
        return statSync(path).isFile()
      } catch {
        return false
      }
    }
    const manifestRel = this.id + '/output/geometry/geometry.manifest'
    const manifest = join(this.root, this.id, 'output', 'geometry', 'geometry.manifest')
    const manifestPresent = await withSourceDirectory(
      dirname(manifest),
      async (directory) =>
        lstat(join(directory, 'geometry.manifest')).then(
          () => true,
          () => false,
        ),
    ).catch(() => false)
    if (manifestPresent) {
      const manifestText = await readText(this.root, manifestRel)
      if (manifestText === null) return false
      const invalid = await findInvalidSnapshotManifest(manifest, {
        fileExists: isRegularFile,
        readTextFile: async () => manifestText,
        realPath: (path) => realpath(path),
      })
      return invalid === null
    }
    const declaredDef =
      this.design && this.stepName
        ? join(this.root, this.id, 'output', `${this.design}_${this.stepName}.def.gz`)
        : null
    try {
      return await canMaterialize(
        {
          fileExists: isRegularFile,
          readTextFile: async () => {
            const text = await readText(
              this.root,
              this.id + '/output/geometry/headless.json',
            )
            if (text === null) throw new Error('Unreadable headless marker')
            return text
          },
          realPath: (path) => realpath(path),
        },
        this.root,
        manifest,
        this.stepName,
        declaredDef,
      )
    } catch {
      return false
    }
  }

  async feature(kind: 'step' | 'db' | 'map' = 'step'): Promise<Fields> {
    if (!this.id) return {}
    for (const stem of this.stems) {
      const data = await this.json('feature/' + stem + '.' + kind + '.json')
      if (Object.keys(data).length) return data
    }
    return {}
  }

  async report(name: string): Promise<string> {
    return this.id ? ((await readText(this.root, this.id + '/report/' + name)) ?? '') : ''
  }

  async lecResult(): Promise<Fields> {
    if (!this.id) return {}
    const files = await entries(join(this.root, this.id, 'output'))
    const result = files.find(
      (file) => file.isFile() && /_post_?route_?lec_result\.json$/i.test(file.name),
    )
    return result ? this.json('output/' + result.name) : {}
  }
}

export type StepLookup = Awaited<ReturnType<typeof stepDirectoryLookup>>

async function readWorkspaceDesign(root: string): Promise<string | null> {
  for (const [relative, format] of [
    ['home/params.toml', 'toml'],
    ['home/parameters.json', 'json'],
  ] as const) {
    const raw = await readText(root, relative)
    if (raw === null) continue
    try {
      const parsed = parseWorkspaceParametersText(raw, format, root)
      const design = label(parsed.Design) ?? label(parsed.design)
      if (design) return design
    } catch {
      // Malformed parameter file leaves declared DEF unknown.
    }
  }
  return null
}

/** root is the canonical, window-authorized workspace. */
export async function stepDirectoryLookup(root: string) {
  const [{ schemaVersion, steps }, children, design] = await Promise.all([
    readReconciledFlow(root),
    entries(root),
    readWorkspaceDesign(root),
  ])
  const directories = children
    .filter((item) => item.isDirectory())
    .map((item) => item.name)
  const directoryRequired = schemaVersion === 3
  function step(name: string): StepFiles {
    const [legacy, row] = directoryRows.find(([, r]) => r.persisted === name) ?? []
    if (!row || !legacy) throw new Error('Unknown analysis step')
    const record = steps.findLast((s) => s.name === name || s.name === legacy)
    const preferred = resolveEccStepDirectory(name, steps)
    const aliases = [row.base, ...row.legacy, name, legacy]
    const id = directories.includes(preferred)
      ? preferred
      : record?.directory
        ? null
        : (aliases
            .map((alias) => directories.find((dir) => dir.replace(/^\d+_/, '') === alias))
            .find(Boolean) ?? null)
    const stepName = label(record?.name) ?? name
    const state = record && typeof record.state === 'string' ? record.state.trim() : null
    // Mirror WorkspaceResourceService.readFlowStep + buildStepResource: schema-3
    // ledgers require a valid workspace step directory, any explicit directory must
    // pass isWorkspaceStepDirectory, the tool must expose layout resources, and the
    // discovered layout directory must match the directory WorkspaceResourceService
    // resolves for this step.
    const recordTool = (label(record?.tool) ?? 'unknown').toLowerCase()
    const toolExposesLayout =
      record !== undefined &&
      ['ecc', 'ifp', 'placeopt', 'dreamplace', 'sizer'].includes(recordTool)
    const recordDirectoryValid =
      record !== undefined &&
      toolExposesLayout &&
      (!(directoryRequired || record.directory !== undefined) ||
        isWorkspaceStepDirectory(record.directory))
    const viewerResolvedDir =
      recordDirectoryValid && record
        ? isWorkspaceStepDirectory(record.directory)
          ? record.directory
          : workspaceStepDirectoryName(label(record.name) ?? name, recordTool)
        : null
    const resolvableInLedger =
      recordDirectoryValid && viewerResolvedDir !== null && id === viewerResolvedDir
    return new StepFiles(
      root,
      id,
      state,
      [...new Set([name, legacy])],
      stepName,
      design,
      resolvableInLedger,
    )
  }
  return { step, emirConfig: () => readJson(root, 'config/emir_ecc.json') }
}
