import { randomUUID } from 'node:crypto'
import { lstat, mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import {
  buildIcs55_9tClosureRecipes,
  buildIcs55_9tSweepRequest,
  pickBestClosureCandidate,
} from '@ecos/ai-core/closure'
import {
  DEFAULT_ICS55_DATA_VERSION,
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
import { isPathWithinRoot } from '../pathScope'
import { isIcs55ReleaseCandidate, isIcs55V2Release } from '../ics55Pdk'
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
  defaultPdk?: () => Promise<string | undefined>
}
async function readEccTomlPdk(root: string): Promise<{ name?: string; root?: string }> {
  const raw = await text(root, 'ecc.toml', 256 * 1024)
  if (raw === null) return {}
  try {
    const parsed = parseToml(raw)
    const pdk =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>).pdk
        : null
    if (!pdk || typeof pdk !== 'object' || Array.isArray(pdk)) return {}
    const record = pdk as Record<string, unknown>
    const name =
      typeof record.name === 'string' && record.name.trim()
        ? record.name.trim()
        : undefined
    const pdkRoot =
      typeof record.root === 'string' && record.root.trim()
        ? record.root.trim()
        : undefined
    return { name, root: pdkRoot }
  } catch {
    return {}
  }
}
async function canonicalExistingOrResolved(
  base: string,
  target: string,
): Promise<string> {
  const resolved = resolve(base, target)
  return await realpath(resolved).catch(() => resolved)
}
async function resolveCandidateDir(
  root: string,
  workspacePath: string | undefined,
  workspaceId: string,
): Promise<string> {
  const raw = workspacePath ? resolve(root, workspacePath) : join(root, workspaceId)
  const canonical = await realpath(raw).catch((error) => {
    if (missing(error)) return raw
    throw error
  })
  if (!isPathWithinRoot(canonical, root) || canonical === root) {
    throw Error('Candidate path mismatch')
  }
  return canonical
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
      const base = manifest.base_design
      const explicitPdk = base.pdk?.trim().toLowerCase()
      const requirementFamily = base.pdk_requirement?.familyId?.trim().toLowerCase()
      const eccPdk =
        !base.pdk_root?.trim() || (!explicitPdk && !requirementFamily)
          ? await readEccTomlPdk(root)
          : {}
      const isIcs55 =
        explicitPdk === 'ics55' ||
        requirementFamily === 'ics55' ||
        (!explicitPdk && !requirementFamily && eccPdk.name?.toLowerCase() === 'ics55')
      if (!isIcs55) throw Error('ICS55 PDK required')
      const requiredVersion = base.pdk_requirement?.version?.trim()
      if (requiredVersion && !isIcs55ReleaseCandidate(requiredVersion))
        throw Error('ICS55 9T required')
      const rawPdk =
        base.pdk_root?.trim() || eccPdk.root || (await this.runner.defaultPdk?.())?.trim()
      if (rawPdk) {
        const pdk = await realpath(resolve(root, rawPdk)).catch(() => null)
        if (!pdk) throw Error('ICS55 PDK required')
        const version = await text(pdk, 'VERSION', 128)
        if (
          version !== null
            ? version.trim() !== DEFAULT_ICS55_DATA_VERSION
            : !(
                await lstat(join(pdk, 'IP/STD_cell/ICsprout55_SC9T_BASIC_SVT')).catch(
                  () => null,
                )
              )?.isDirectory()
        )
          throw Error('ICS55 9T required')
      } else if (requiredVersion) {
        if (!isIcs55V2Release(requiredVersion)) throw Error('ICS55 9T required')
      } else {
        throw Error('ICS55 PDK required')
      }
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
      const updatedManifest = await readProjectManifest(root)
      for (const row of batch) {
        const w = updatedManifest.workspaces.find(
          (entry) => entry.workspace_id === row.workspaceId,
        )
        const dir = await resolveCandidateDir(root, w?.workspace_path, row.workspaceId)
        await this.runner.start(dir)
      }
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
      const dir = await resolveCandidateDir(root, w?.workspace_path, m.workspaceId)
      const parsed = w
        ? parseQorReport(
            await text(join(dir, 'home'), 'qor_report.json', 4 * 1024 * 1024),
          )
        : null
      const reportWorkspace = parsed?.workspace
        ? await canonicalExistingOrResolved(root, parsed.workspace)
        : null
      const report = parsed && reportWorkspace === dir ? parsed : null
      const metrics = w?.metrics_summary
      candidates.push({
        ...m,
        // ECC records live runs separately until the manifest is reconciled.
        status: manifest.runtime_processes?.[m.workspaceId]
          ? 'running'
          : await persistedStatus(join(dir, 'home'), w?.status ?? 'missing'),
        score: report?.scalar_summary.score ?? null,
        feasibility: report?.feasibility.status ?? null,
        ...(report?.feasibility.verdict !== undefined
          ? { feasibilityVerdict: report.feasibility.verdict }
          : {}),
        ...(report?.feasibility.closure_gap !== undefined
          ? { closureGap: report.feasibility.closure_gap }
          : {}),
        ...(report?.quality_potential_summary !== undefined
          ? { qualityPotentialScore: report.quality_potential_summary?.score ?? null }
          : {}),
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
  private async candidate(projectRoot: string, id: string) {
    const root = await sourceRoot(projectRoot)
    const [statusResult, manifest] = await Promise.all([
      this.status(root),
      readProjectManifest(root),
    ])
    const row = statusResult.candidates.find((c) => c.workspaceId === id)
    const w = manifest.workspaces.find((entry) => entry.workspace_id === id)
    if (!row || row.status === 'missing' || !w) throw Error('Unknown candidate')
    const rawDir = resolve(root, w.workspace_path)
    const info = await lstat(rawDir).catch(() => null)
    const dir = await realpath(rawDir).catch(() => null)
    if (
      !info?.isDirectory() ||
      info.isSymbolicLink() ||
      !dir ||
      !isPathWithinRoot(dir, root) ||
      dir === root
    )
      throw Error('Unknown candidate')
    return { root, row, dir }
  }
  async selectBaseline(root: string, id: string) {
    const { root: canonicalRoot, row } = await this.candidate(root, id)
    if (!eligible(row)) throw Error('Candidate has no passing QoR report')
    await this.runner.baseline(canonicalRoot, id)
    return this.status(canonicalRoot)
  }
  async openCandidate(root: string, id: string) {
    const { dir } = await this.candidate(root, id)
    return this.runner.open(dir)
  }
}
