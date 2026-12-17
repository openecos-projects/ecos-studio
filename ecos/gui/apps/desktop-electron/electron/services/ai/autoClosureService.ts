import { randomUUID } from 'node:crypto'
import { lstat, mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  buildIcs55_9tClosureRecipes,
  buildIcs55_9tSweepRequest,
  pickBestClosureCandidate,
} from '@ecos/ai-core/closure'
import {
  parseQorReport,
  type DesktopAutoClosureLaunchRequest,
  type DesktopAutoClosureStatusResult,
  type DesktopClosureRecipe,
  type DesktopClosureCandidate,
  type ChipViewerOpenResult,
} from '@ecos-studio/shared'
import {
  missing,
  readSourceText,
  sourceRoot,
  withSourceDirectory,
} from '../studioSourcesJail'
import { readProjectManifest, readWorkspaceFlowFile } from '../eccCli/persistedState'
import { workspaceFlowStepStatus } from '../workspaceQorAnalysis'

// Keep the original Track B ids readable for existing projects and callers.
const utilization = { balanced: 0.5, relaxed: 0.42, compact: 0.58 }
const kitIds = new Set<string>(buildIcs55_9tClosureRecipes().map((r) => r.id))
type Mapping = Pick<DesktopClosureCandidate, 'workspaceId' | 'recipe'>
interface Runner {
  create(root: string, id: string, settings: string[]): Promise<void>
  start(directory: string): Promise<void>
  baseline(root: string, id: string): Promise<void>
  open(directory: string): Promise<ChipViewerOpenResult>
}
async function text(dir: string, name: string, max = 1024 * 1024) {
  return withSourceDirectory(
    dir,
    async (d, verify) => (await readSourceText(join(d, name), max, verify)).content,
  ).catch((error) => {
    if (!missing(error)) throw error
    return null
  })
}
function validRecipe(value: unknown): value is DesktopClosureRecipe {
  return (
    typeof value === 'string' && (Object.hasOwn(utilization, value) || kitIds.has(value))
  )
}
async function readMapping(root: string): Promise<Mapping[]> {
  const raw = await text(join(root, '.ecos'), 'auto-closure.json', 65536)
  if (raw === null) return []
  const data = JSON.parse(raw)
  if (
    data?.version !== 1 ||
    !Array.isArray(data.candidates) ||
    data.candidates.length > 256 ||
    !data.candidates.every(
      (m: Mapping) =>
        validRecipe(m?.recipe) &&
        typeof m.workspaceId === 'string' &&
        /^[A-Za-z_][\w-]{1,79}$/.test(m.workspaceId) &&
        m.workspaceId.endsWith('_' + m.recipe),
    )
  )
    throw Error('Invalid closure mapping')
  return data.candidates.map(({ workspaceId, recipe }: Mapping) => ({
    workspaceId,
    recipe,
  }))
}
async function persist(root: string, candidates: Mapping[]) {
  const folder = join(root, '.ecos')
  await mkdir(folder, { recursive: true })
  await withSourceDirectory(folder, async (dir, verify) => {
    const tmp = join(dir, '.closure-' + randomUUID())
    try {
      await writeFile(tmp, JSON.stringify({ version: 1, candidates }, null, 2) + '\n', {
        flag: 'wx',
        mode: 0o600,
      })
      await verify()
      await rename(tmp, join(dir, 'auto-closure.json'))
    } finally {
      await rm(tmp, { force: true })
    }
  })
}
function finite(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
// Project manifests can remain not_started after a complete CLI run. Check the
// current flow before allowing a saved QoR report to participate in ranking.
async function persistedStatus(
  home: string,
  fallback: DesktopClosureCandidate['status'],
): Promise<DesktopClosureCandidate['status']> {
  if (fallback === 'missing' || fallback === 'archived') return fallback
  const flow = await withSourceDirectory(home, async (dir, verify) => {
    const path = join(dir, 'flow.json')
    if (!(await lstat(path)).isFile()) throw Error('Expected regular flow file')
    const result = await readWorkspaceFlowFile(path)
    await verify()
    return result
  }).catch((err) => {
    if (missing(err)) return null
    throw err
  })
  if (!flow) return fallback
  const states = flow.steps.map((s) =>
    s.checklistBlocked ? 'failed' : workspaceFlowStepStatus(s.state),
  )
  if (states.includes('failed')) return 'failed'
  if (states.includes('running')) return 'running'
  if (!states.length || states.some((s) => !s || s === 'unstart')) return 'not_started'
  if (states.includes('warning')) return 'warning'
  return states.some((s) => s === 'success' || s === 'reused') ? 'success' : 'not_started'
}
function eligible(c: DesktopClosureCandidate) {
  return (
    (c.status === 'success' || c.status === 'warning') &&
    c.feasibility === 'PASS' &&
    c.score !== null
  )
}
export class AutoClosureService {
  private readonly launching = new Set<string>()
  constructor(private readonly runner: Runner) {}
  async launch(input: DesktopAutoClosureLaunchRequest) {
    const root = await sourceRoot(input.projectRoot)
    const recipes: DesktopClosureRecipe[] = input.recipes ?? [
      'balanced',
      'relaxed',
      'compact',
    ]
    if (
      !Array.isArray(recipes) ||
      recipes.length < 2 ||
      recipes.length > 3 ||
      new Set(recipes).size !== recipes.length ||
      !recipes.every(validRecipe) ||
      (input.coreUtil != null &&
        (finite(input.coreUtil) === null || input.coreUtil < 0 || input.coreUtil > 1)) ||
      typeof input.prefix !== 'string' ||
      !/^[_a-zA-Z][\w-]{0,42}$/.test(input.prefix) ||
      !['candidate', 'workspace-write'].includes(input.policy)
    )
      throw Error('Invalid closure recipes or prefix')
    if (this.launching.has(root)) throw Error('Closure launch in progress')
    this.launching.add(root)
    try {
      const manifest = await readProjectManifest(root)
      const pdk = manifest.base_design.pdk_root
      if (manifest.base_design.pdk !== 'ics55' || !pdk) throw Error('ICS55 PDK required')
      const version = await text(pdk, 'VERSION', 128)
      if (
        version !== null
          ? version.trim() !== 'ics55-v2'
          : !(
              await lstat(join(pdk, 'IP/STD_cell/ICsprout55_SC9T_BASIC_SVT')).catch(
                () => null,
              )
            )?.isDirectory()
      )
        throw Error('ICS55 9T required')
      // Never take arbitrary ECC --set arguments from the renderer.
      const presets = buildIcs55_9tClosureRecipes({ coreUtil: input.coreUtil }).filter(
        (r) => recipes.includes(r.id),
      )
      const { prefix, variants } = buildIcs55_9tSweepRequest(presets, {
        prefix: input.prefix,
        policy: input.policy,
      })
      const batch = recipes.map((recipe) => ({
        workspaceId: prefix + '_' + recipe,
        recipe,
      }))
      const existing = await readMapping(root)
      if (existing.length + batch.length > 256) throw Error('Too many closure candidates')
      const reserved = new Set([
        ...manifest.workspaces.map((w) => w.workspace_id),
        ...existing.map((w) => w.workspaceId),
      ])
      for (const { workspaceId } of batch) {
        if (
          reserved.has(workspaceId) ||
          (await lstat(join(root, workspaceId)).catch((e) => {
            if (!missing(e)) throw e
            return null
          }))
        )
          throw Error('Candidate already exists')
      }
      for (const row of batch) {
        const recipe = row.recipe
        const settings =
          recipe === 'balanced' || recipe === 'relaxed' || recipe === 'compact'
            ? ['floorplan.core_util=' + utilization[recipe]]
            : variants.find((v) => v.suffix === recipe)?.sets
        if (!settings) throw Error('Invalid closure recipe')
        await this.runner.create(root, row.workspaceId, settings)
        existing.push(row)
        await persist(root, existing)
      }
      for (const row of batch) await this.runner.start(join(root, row.workspaceId))
      return await this.status(root)
    } finally {
      this.launching.delete(root)
    }
  }
  async status(projectRoot: string): Promise<DesktopAutoClosureStatusResult> {
    const root = await sourceRoot(projectRoot)
    const manifest = await readProjectManifest(root)
    const candidates: DesktopClosureCandidate[] = []
    for (const m of await readMapping(root)) {
      const w = manifest.workspaces.find((w) => w.workspace_id === m.workspaceId)
      const dir = join(root, m.workspaceId)
      if (w && w.workspace_path !== dir) throw Error('Candidate path mismatch')
      const parsed = w
        ? parseQorReport(
            await text(join(dir, 'home'), 'qor_report.json', 4 * 1024 * 1024),
          )
        : null
      const report = parsed?.workspace === dir ? parsed : null
      const metrics = w?.metrics_summary
      candidates.push({
        ...m,
        // ECC records live runs separately until the manifest is reconciled.
        status: manifest.runtime_processes?.[m.workspaceId]
          ? 'running'
          : await persistedStatus(join(dir, 'home'), w?.status ?? 'missing'),
        score: report?.scalar_summary.score ?? null,
        feasibility: report?.feasibility.status ?? null,
        wns:
          finite(metrics?.wns) ??
          report?.feasibility.gates.find((g) => g.timing_slack)?.timing_slack?.wns_ns ??
          null,
        area: finite(metrics?.area),
        drcCount:
          finite(metrics?.drc_count) ??
          (report?.feasibility.gates.some(
            (g) => g.id === 'GATE_DRC' && g.state === 'passed',
          )
            ? 0
            : null),
        powerUw: report?.power?.total_uw ?? null,
      })
    }
    const best = pickBestClosureCandidate(
      candidates.filter(eligible).map((c) => ({
        workspaceId: c.workspaceId,
        drcCount: c.drcCount,
        setupWnsNs: c.wns,
        qorScore: c.score,
        dieAreaUm2: c.area,
      })),
    )?.winner
    return {
      candidates,
      bestWorkspaceId: best?.workspaceId ?? null,
      baselineWorkspaceId: manifest.qor_baseline?.workspace_id ?? null,
    }
  }
  private async candidate(root: string, id: string) {
    const row = (await this.status(root)).candidates.find((c) => c.workspaceId === id)
    if (
      !row ||
      row.status === 'missing' ||
      (await realpath(join(root, id))) !== join(root, id)
    )
      throw Error('Unknown candidate')
    return row
  }
  async selectBaseline(root: string, id: string) {
    if (!eligible(await this.candidate(root, id)))
      throw Error('Candidate has no passing QoR report')
    await this.runner.baseline(root, id)
    return this.status(root)
  }
  async openCandidate(root: string, id: string) {
    await this.candidate(root, id)
    return this.runner.open(join(root, id))
  }
}
