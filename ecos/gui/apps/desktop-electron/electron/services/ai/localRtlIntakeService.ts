import { designFiles, type PpaPreflight } from './ppaPreflight'
import { randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  opendir,
  readFile,
  realpath,
  rmdir,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { buildPhasedIntakeReport, inferRtlStructure } from '@ecos/ai-core/intake'
import { WORKSPACE_FLOW_DEFAULTS, workspaceFlowOverrides } from '@ecos-studio/shared'
import { applyDraftTransactionally, validateFiles } from './draftFiles'
import type {
  DesktopRtlStudioApplyRequest,
  DesktopRtlStudioApplyResult,
  LocalRtlInspectRequest,
  LocalRtlInspectResult,
  LocalRtlCreateProjectRequest,
  LocalRtlCreateProjectResult,
} from '@ecos-studio/shared'
import { parseFilelistContent, resolveFilelistPath } from '../designFilelist'
import type { EccCliProcess } from '../eccCli/cliProcess'
import {
  createdProjectRoot,
  removeCreatedProjectRoot,
} from '../eccCli/createdProjectRoot'
import { workspaceEmirSettings } from '../eccCli/workspaceEmir'
import { readProjectManifest } from '../eccCli/persistedState'
import { isPathWithinRoot } from '../pathScope'
import {
  isExcludedSourceName,
  readSourceText,
  sourcePath,
  sourceRoot,
  withSourceDirectory,
} from '../studioSourcesJail'
import { ensureSourceParent, verifyRtl } from './rtlChecks'

const extensions = /\.(?:s?v|s?vh|sdc|f)$/i
const filelistExtensions = /\.(?:f|fl|filelist)$/i
const maxFile = 1024 * 1024
const WORKSPACE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

interface ParsedProjectEccToml {
  exists: boolean
  designTop?: string
  designRtl: string[]
  designClockPort?: string
  designFrequencyMhz?: number
  designSdc?: string
  flowNoClock?: boolean
  flowPreset?: string
  params?: Record<string, unknown>
  pdkRoot?: string
}

async function readProjectEccToml(projectRoot: string): Promise<ParsedProjectEccToml> {
  let raw: string
  try {
    raw = await readFile(join(projectRoot, 'ecc.toml'), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { exists: false, designRtl: [] }
    }
    throw error
  }
  let parsed: unknown
  try {
    parsed = parseToml(raw)
  } catch {
    return { exists: true, designRtl: [] }
  }
  const doc = isRecord(parsed) ? parsed : {}
  const design = isRecord(doc.design) ? doc.design : {}
  const flow = isRecord(doc.flow) ? doc.flow : {}
  const pdk = isRecord(doc.pdk) ? doc.pdk : {}
  const rtlRaw = design.rtl
  const designRtl = Array.isArray(rtlRaw)
    ? rtlRaw.filter(
        (entry): entry is string => typeof entry === 'string' && entry.trim() !== '',
      )
    : typeof rtlRaw === 'string' && rtlRaw.trim()
      ? [rtlRaw.trim()]
      : []
  return {
    exists: true,
    designTop:
      typeof design.top === 'string' && design.top.trim() ? design.top.trim() : undefined,
    designRtl,
    designClockPort:
      typeof design.clock_port === 'string' && design.clock_port.trim()
        ? design.clock_port.trim()
        : undefined,
    designFrequencyMhz:
      typeof design.frequency_mhz === 'number' && Number.isFinite(design.frequency_mhz)
        ? design.frequency_mhz
        : undefined,
    designSdc:
      typeof design.sdc === 'string' && design.sdc.trim() ? design.sdc.trim() : undefined,
    flowNoClock: typeof flow.no_clock === 'boolean' ? flow.no_clock : undefined,
    flowPreset: typeof flow.preset === 'string' ? flow.preset : undefined,
    params: isRecord(doc.params) ? doc.params : undefined,
    pdkRoot:
      typeof pdk.root === 'string' && pdk.root.trim() ? pdk.root.trim() : undefined,
  }
}

function resolveProjectEntryPath(projectRoot: string, entry: string): string {
  const trimmed = entry.trim()
  return isAbsolute(trimmed) ? resolve(trimmed) : resolve(projectRoot, trimmed)
}

async function expandFilelistPaths(
  filelistPath: string,
  visited = new Set<string>(),
  depth = 0,
): Promise<string[]> {
  const canonical = resolve(filelistPath)
  if (visited.has(canonical) || depth > 8) return []
  visited.add(canonical)
  const info = await lstat(canonical)
  if (info.isSymbolicLink() || (await realpath(canonical)) !== canonical) {
    throw Error('Symlink in RTL selection')
  }
  if (!info.isFile() || info.size > maxFile) throw Error('RTL source limit exceeded')
  const { content } = await withSourceDirectory(dirname(canonical), (dir, verify) =>
    readSourceText(join(dir, basename(canonical)), info.size, verify),
  )
  const dir = dirname(canonical)
  const out: string[] = []
  for (const line of parseFilelistContent(content)) {
    if (line.kind !== 'file') continue
    const resolved = resolve(resolveFilelistPath(line.path, dir))
    if (filelistExtensions.test(resolved)) {
      out.push(...(await expandFilelistPaths(resolved, visited, depth + 1)))
    } else if (extensions.test(resolved)) {
      out.push(resolved)
    }
  }
  return out
}

async function expandCandidates(candidates: readonly string[]): Promise<string[]> {
  const expanded: string[] = []
  const seen = new Set<string>()
  for (const candidate of candidates) {
    const paths = filelistExtensions.test(candidate)
      ? await expandFilelistPaths(candidate)
      : [resolve(candidate)]
    for (const p of paths) {
      if (seen.has(p)) continue
      seen.add(p)
      expanded.push(p)
    }
  }
  return expanded
}

export async function resolveProjectRtlSources(projectRoot: string): Promise<string[]> {
  const root = await sourceRoot(projectRoot)
  const toml = await readProjectEccToml(root)
  const manifest = await readProjectManifest(root).catch(() => null)

  const existingFrom = async (entries: readonly string[]): Promise<string[]> => {
    const out: string[] = []
    for (const entry of entries) {
      if (!entry.trim()) continue
      const resolved = resolveProjectEntryPath(root, entry)
      if (await pathExists(resolved)) out.push(resolved)
    }
    return out
  }

  // Priority 1: ecc.toml [design] rtl (authoritative ECC project configuration)
  const tomlRtl = await existingFrom(toml.designRtl)
  if (tomlRtl.length) {
    const expanded = await expandCandidates(tomlRtl)
    if (expanded.length) return expanded
  }

  // Priority 2: project.json base_design.filelist or base_design.rtl_list
  if (manifest?.base_design.filelist) {
    const filelist = await existingFrom([manifest.base_design.filelist])
    if (filelist.length) {
      const expanded = await expandCandidates(filelist)
      if (expanded.length) return expanded
    }
  }
  if (manifest?.base_design.rtl_list?.length) {
    const manifestRtl = await existingFrom(manifest.base_design.rtl_list)
    if (manifestRtl.length) {
      const expanded = await expandCandidates(manifestRtl)
      if (expanded.length) return expanded
    }
  }

  // Priority 3: conventional rtl/ or src/ folder inside the project
  for (const folder of ['rtl', 'src']) {
    const dir = join(root, folder)
    if (!(await pathExists(dir))) continue
    const info = await lstat(dir)
    if (!info.isDirectory() || info.isSymbolicLink()) continue
    const discovered = await discoverLocalRtlFiles([dir], root)
    if (discovered.some((file) => /\.s?vh?$/i.test(file.relativePath))) {
      return [dir]
    }
  }

  throw Error('当前项目尚未配置可用的 RTL 源码文件')
}

function relativeLabelForPath(path: string, baseRoot?: string): string {
  if (baseRoot && isPathWithinRoot(path, baseRoot)) {
    const rel = relative(baseRoot, path)
    if (rel && !rel.startsWith('..')) return rel
  }
  return basename(path)
}

export async function discoverLocalRtlFiles(paths: readonly string[], baseRoot?: string) {
  if (!Array.isArray(paths) || !paths.length || paths.length > 512)
    throw Error('Invalid RTL selection')
  const files = new Map<
    string,
    { path: string; relativePath: string; sizeBytes: number }
  >()
  let visited = 0,
    total = 0
  async function visit(path: string, relativePath: string, depth: number) {
    if (++visited > 8192 || depth > 16) throw Error('RTL traversal limit exceeded')
    const info = await lstat(path)
    if (info.isSymbolicLink() || (await realpath(path)) !== path)
      throw Error('Symlink in RTL selection')
    if (info.isDirectory()) {
      await withSourceDirectory(path, async (dir, verify) => {
        for await (const entry of await opendir(dir)) {
          if (isExcludedSourceName(entry.name)) continue
          await verify()
          await visit(join(path, entry.name), join(relativePath, entry.name), depth + 1)
        }
      })
    } else if (info.isFile() && extensions.test(path) && !files.has(path)) {
      if (files.size >= 512 || info.size > maxFile || (total += info.size) > 16 * maxFile)
        throw Error('RTL source limit exceeded')
      files.set(path, {
        path,
        relativePath: sourcePath(relativePath),
        sizeBytes: info.size,
      })
    }
  }
  for (const p of paths) {
    if (
      typeof p !== 'string' ||
      !isAbsolute(p) ||
      p.split(/[/\\]/).includes('..') ||
      !basename(p)
    )
      throw Error('Invalid RTL source path')
    const path = resolve(p)
    const isDir = (await lstat(path)).isDirectory()
    const initialRelative =
      paths.length === 1 && isDir
        ? ''
        : baseRoot
          ? relativeLabelForPath(path, baseRoot)
          : basename(path)
    await visit(path, initialRelative, 0)
  }
  const list = [...files.values()].sort((a, b) => a.path.localeCompare(b.path))
  if (new Set(list.map((f) => f.relativePath)).size !== list.length) {
    if (!baseRoot) throw Error('Duplicate RTL relative path')
    // Disambiguate external reference-mode files that share the same basename.
    const counts = new Map<string, number>()
    for (const item of list) {
      counts.set(item.relativePath, (counts.get(item.relativePath) ?? 0) + 1)
    }
    for (const item of list) {
      if ((counts.get(item.relativePath) ?? 0) > 1) {
        const parent = basename(dirname(item.path))
        if (parent) item.relativePath = sourcePath(`${parent}/${basename(item.path)}`)
      }
    }
    if (new Set(list.map((f) => f.relativePath)).size !== list.length) {
      throw Error('Duplicate RTL relative path')
    }
  }
  return list
}

async function inventory(paths: readonly string[], baseRoot?: string) {
  const files = []
  for (const file of await discoverLocalRtlFiles(paths, baseRoot)) {
    const { content, sizeBytes } = await withSourceDirectory(
      dirname(file.path),
      (dir, verify) =>
        readSourceText(join(dir, basename(file.path)), file.sizeBytes, verify),
    )
    files.push({ ...file, sizeBytes, content })
  }
  return files
}

function sources(files: { relativePath: string; content: string }[]) {
  return files
    .filter((f) => /\.s?vh?$/i.test(f.relativePath))
    .map((f) => ({ path: f.relativePath, content: f.content }))
}

export async function inspectLocalRtl(
  input: LocalRtlInspectRequest,
  check?: Parameters<typeof verifyRtl>[2],
  assess?: PpaPreflight,
): Promise<LocalRtlInspectResult> {
  if (
    (input.ppaPreflight !== undefined && typeof input.ppaPreflight !== 'boolean') ||
    (input.topModule !== undefined &&
      (typeof input.topModule !== 'string' ||
        !/^[a-zA-Z_][\w$]*$/.test(input.topModule))) ||
    (input.mpcContract !== undefined &&
      !['generic', 'mpc66_v1'].includes(input.mpcContract))
  )
    throw Error('Invalid inspection settings')
  const projectRoot = input.projectRoot ? await sourceRoot(input.projectRoot) : undefined
  const resolvedPaths =
    projectRoot && (!input.sourcePaths || !input.sourcePaths.length)
      ? await resolveProjectRtlSources(projectRoot)
      : input.sourcePaths
  const files = await inventory(resolvedPaths, projectRoot)
  const rtl = sources(files)
  const info = input.runVerification === false ? undefined : inferRtlStructure(rtl)
  const top = input.topModule ?? info?.recommendedTop
  const fastcheck =
    !info || !top || !info.topCandidates.includes(top)
      ? undefined
      : await verifyRtl(
          rtl.filter((f) => info.rtlFiles.includes(f.path)),
          top,
          check,
        )
  const report = buildPhasedIntakeReport({
    files: rtl,
    topModule: top,
    mpcContract: input.mpcContract,
    fastcheck: fastcheck && {
      ...fastcheck,
      warningCount: fastcheck.diagnostics?.filter((d) => d.severity === 'warning').length,
    },
  })
  const { clockCandidates, resetCandidates, noClockRecommended, mpc66Detected } =
    report.structure
  // Track B also exposes a shortlist excluding instantiated children.
  // Scan once for the entire project, independent of the number of modules.
  const children = new Set<string>()
  for (const file of rtl) {
    if (!report.structure.rtlFiles.includes(file.path)) continue
    for (const match of file.content.matchAll(
      /\b([a-zA-Z_][\w$]*)\s+(?:#\s*\([^;]*?\)\s*)?[a-zA-Z_][\w$]*\s*\(/g,
    ))
      children.add(match[1])
  }
  const roots = report.structure.topCandidates.filter((name) => !children.has(name))
  return {
    ...(assess &&
      input.ppaPreflight !== false &&
      info &&
      top && {
        ppa: await assess({
          files: designFiles(rtl.filter((f) => info.rtlFiles.includes(f.path))),
          topModule: top,
          targetProfile: input.mpcContract === 'mpc66_v1' ? 'mpc-frame' : 'free',
          clockPort: noClockRecommended ? undefined : (info.clockPort ?? undefined),
          noClock: noClockRecommended,
          targetFrequencyMhz: input.targetFrequencyMhz,
        }),
      }),
    files: files.map(({ path, relativePath, sizeBytes }) => ({
      path,
      relativePath,
      sizeBytes,
      testbench:
        report.structure.testbenchFiles.includes(relativePath) &&
        !report.structure.rtlFiles.includes(relativePath),
    })),
    topCandidates: roots.length ? roots : report.structure.topCandidates,
    clockCandidates,
    resetCandidates,
    noClockRecommended,
    mpc66: mpc66Detected,
    designability: report.designability.findings,
    fastcheck,
    report,
  }
}

export type EccRunner = Pick<EccCliProcess, 'run'>

function intakeWorkspaceDefaults(project?: ParsedProjectEccToml) {
  // Leave geometry.mode and its snapshot alias to ECC, including project overrides.
  const overrides = workspaceFlowOverrides(project?.params)
  const sets: string[] = []
  if (overrides.replay_enabled === undefined)
    sets.push('replay.enabled=' + WORKSPACE_FLOW_DEFAULTS.replay_enabled)
  if (project?.flowPreset && project.flowPreset !== 'rtl2gds') return sets
  if (overrides.clock_tree === undefined)
    sets.push('geometry.clock_tree=' + WORKSPACE_FLOW_DEFAULTS.clock_tree)
  if (overrides.sta_max_parallel_corners === undefined)
    sets.push(
      'sta.max_parallel_corners=' + WORKSPACE_FLOW_DEFAULTS.sta_max_parallel_corners,
    )
  return sets
}

export async function createIntakeWorkspace(
  cli: EccRunner,
  root: string,
  id: string,
  sets: readonly string[] = [],
  range?: { from?: string; to?: string; pdkRoot?: string; preset?: string },
) {
  const settings = await workspaceEmirSettings(root, sets, range)
  await cli.run(
    [
      'workspace',
      'create',
      id,
      '--project',
      root,
      '--path',
      join(root, id),
      '--command-id',
      randomUUID(),
      '--no-wait',
      ...(range?.from ? ['--from', range.from] : []),
      ...(range?.to ? ['--to', range.to] : []),
      ...settings.flatMap((s) => ['--set', s]),
    ],
    { cwd: root },
  )
}

export async function createProjectFromIntake(
  input: LocalRtlCreateProjectRequest,
  cli: EccRunner,
): Promise<LocalRtlCreateProjectResult> {
  return (await createProject(input, cli)).project
}

async function resolveNextWorkspaceId(
  projectRoot: string,
  requestedId?: string,
): Promise<string> {
  if (requestedId !== undefined && requestedId.trim() !== '') {
    const id = requestedId.trim()
    if (!WORKSPACE_ID_RE.test(id) || id === '.' || id === '..') {
      throw Error('Invalid workspace name')
    }
    if (await pathExists(join(projectRoot, id))) {
      throw Error(`Workspace directory already exists: ${id}`)
    }
    return id
  }
  const manifest = await readProjectManifest(projectRoot).catch(() => null)
  const existingNames = manifest
    ? manifest.workspaces.flatMap((ws) => [ws.workspace_id, basename(ws.workspace_path)])
    : []
  let maxNumber = 0
  for (const name of existingNames) {
    const match = /^ws_(\d+)$/.exec(name)
    if (match) {
      const n = Number(match[1])
      if (Number.isFinite(n) && n > maxNumber) maxNumber = n
    }
  }
  for (let next = maxNumber + 1; next <= maxNumber + 1000; next++) {
    const candidate = `ws_${String(next).padStart(4, '0')}`
    if (!(await pathExists(join(projectRoot, candidate)))) return candidate
  }
  throw Error('Unable to allocate workspace name')
}

export async function createWorkspaceFromIntake(
  input: LocalRtlCreateProjectRequest,
  cli: EccRunner,
): Promise<LocalRtlCreateProjectResult> {
  const { existingProjectRoot, topModule, noClock, clockPort, frequencyMhz } = input
  if (
    typeof existingProjectRoot !== 'string' ||
    !existingProjectRoot.trim() ||
    typeof topModule !== 'string' ||
    !/^[a-zA-Z_][\w$]*$/.test(topModule) ||
    !['generic', 'mpc66_v1'].includes(input.mpcContract) ||
    typeof noClock !== 'boolean' ||
    (!noClock &&
      (!clockPort ||
        typeof clockPort !== 'string' ||
        !/^[_a-zA-Z][\w$]*$/.test(clockPort) ||
        typeof frequencyMhz !== 'number' ||
        !Number.isFinite(frequencyMhz) ||
        frequencyMhz <= 0))
  )
    throw Error('Invalid project settings')

  const root = await sourceRoot(existingProjectRoot)
  const workspaceId = await resolveNextWorkspaceId(root, input.workspaceId)
  const rtlSources = await resolveProjectRtlSources(root)
  const files = await inventory(rtlSources, root)
  const report = buildPhasedIntakeReport({
    files: sources(files),
    topModule,
    mpcContract: input.mpcContract,
  })
  if (report.structure.state !== 'pass') throw Error('Top module not found')
  if (
    input.mpcContract === 'mpc66_v1' &&
    (!report.mpc66Check?.passed || noClock || clockPort !== 'clock')
  )
    throw Error('Expected MPC66 v1 clock and five ports')

  const rtl = files
    .filter(
      (f) => report.structure.rtlFiles.includes(f.relativePath) && /\.s?v$/i.test(f.path),
    )
    .map((f) => f.path)
  if (!rtl.length) throw Error('No design source files')

  const toml = await readProjectEccToml(root)
  const pdk = input.pdkRoot !== undefined ? await sourceRoot(input.pdkRoot) : undefined
  const projectSets: string[] = []
  const projectUnsets: string[] = []

  if (!toml.designTop || toml.designTop !== topModule) {
    projectSets.push('design.top=' + topModule)
  }
  if (!toml.designRtl.length) {
    projectSets.push('design.rtl=' + JSON.stringify(rtl))
  }
  if (!toml.pdkRoot && pdk) {
    projectSets.push('pdk.root=' + pdk)
  }
  if (noClock) {
    if (toml.flowNoClock !== true) projectSets.push('flow.no_clock=true')
    if (toml.designClockPort) projectUnsets.push('design.clock_port')
    if (toml.designFrequencyMhz !== undefined) projectUnsets.push('design.frequency_mhz')
    if (toml.designSdc) projectUnsets.push('design.sdc')
  } else {
    if (toml.flowNoClock === true) projectSets.push('flow.no_clock=false')
    if (!toml.designClockPort || toml.designClockPort !== clockPort) {
      projectSets.push('design.clock_port=' + clockPort)
    }
    if (!toml.designSdc && toml.designFrequencyMhz === undefined) {
      projectSets.push('design.frequency_mhz=' + frequencyMhz)
    }
  }

  if (projectSets.length || projectUnsets.length) {
    await cli.run(
      [
        'project',
        'apply',
        '--project',
        root,
        ...projectSets.flatMap((s) => ['--set', s]),
        ...projectUnsets.flatMap((u) => ['--unset', u]),
        '--no-wait',
      ],
      { cwd: root },
    )
  }

  const workspaceSets = intakeWorkspaceDefaults(toml)
  if (
    !noClock &&
    !toml.designSdc &&
    frequencyMhz !== undefined &&
    toml.designFrequencyMhz !== undefined &&
    toml.designFrequencyMhz !== frequencyMhz
  ) {
    workspaceSets.push('design.frequency_mhz=' + frequencyMhz)
  }

  await createIntakeWorkspace(cli, root, workspaceId, workspaceSets, {
    pdkRoot: toml.pdkRoot ?? pdk,
  })
  return { projectPath: root, workspaceId }
}

export async function createDraftProject(
  input: DesktopRtlStudioApplyRequest,
  cli: EccRunner,
  pdkRoot?: string,
) {
  const settings = input.newProject
  validateFiles(input.files)
  if (
    !settings ||
    !input.files.some((f) => f.path === settings.testbenchPath) ||
    input.files.some((f) => f.path.split('/')[0] === 'main')
  )
    throw Error('Invalid draft project')
  return createProject(
    {
      ...settings,
      pdkRoot,
      targetDirectory: input.projectRoot,
      sourcePaths: [],
      importMode: 'reference',
    },
    cli,
    input,
  )
}

async function createProject(
  input: LocalRtlCreateProjectRequest,
  cli: EccRunner,
  draft?: DesktopRtlStudioApplyRequest,
) {
  const { projectName, topModule, noClock, clockPort, frequencyMhz } = input
  if (
    typeof projectName !== 'string' ||
    !/^\p{L}[\p{L}\p{N}_.-]{0,79}$/u.test(projectName) ||
    typeof topModule !== 'string' ||
    !/^[a-zA-Z_][\w$]*$/.test(topModule) ||
    !['copy', 'reference'].includes(input.importMode) ||
    !['generic', 'mpc66_v1'].includes(input.mpcContract) ||
    typeof noClock !== 'boolean' ||
    (!noClock &&
      (!clockPort ||
        typeof clockPort !== 'string' ||
        !/^[_a-zA-Z][\w$]*$/.test(clockPort) ||
        typeof frequencyMhz !== 'number' ||
        !Number.isFinite(frequencyMhz) ||
        frequencyMhz <= 0))
  )
    throw Error('Invalid project settings')
  const root = join(await sourceRoot(input.targetDirectory), projectName)
  const pdk = input.pdkRoot !== undefined ? await sourceRoot(input.pdkRoot) : undefined
  const files = draft
    ? draft.files
        .filter((f) => f.path !== draft.newProject?.testbenchPath)
        .map((f) => ({ ...f, path: join(root, f.path), relativePath: f.path }))
    : await inventory(input.sourcePaths)
  const report = buildPhasedIntakeReport({
    files: sources(files),
    topModule,
    mpcContract: input.mpcContract,
  })
  if (report.structure.state !== 'pass') throw Error('Top module not found')
  if (
    input.mpcContract === 'mpc66_v1' &&
    (!report.mpc66Check?.passed || noClock || clockPort !== 'clock')
  )
    throw Error('Expected MPC66 v1 clock and five ports')
  const copy = input.importMode === 'copy'
  const location = (file: (typeof files)[number]) =>
    copy ? join(root, 'rtl', file.relativePath) : file.path
  const rtl = files
    .filter(
      (f) => report.structure.rtlFiles.includes(f.relativePath) && /\.s?v$/i.test(f.path),
    )
    .map(location)
  if (!rtl.length) throw Error('No design source files')
  const sdcs = files.filter((f) => /\.sdc$/i.test(f.path))
  if (!noClock && sdcs.length > 1) throw Error('Select a single SDC file')
  const settings = [
    'design.top=' + topModule,
    'design.rtl=' + JSON.stringify(rtl),
    'flow.no_clock=' + noClock,
    ...(pdk ? ['pdk.root=' + pdk] : []),
    ...(noClock
      ? []
      : ['design.clock_port=' + clockPort, 'design.frequency_mhz=' + frequencyMhz]),
  ]
  if (!noClock && sdcs.length) settings.push('design.sdc=' + location(sdcs[0]))
  await mkdir(root, { mode: 0o700 })
  const created = await createdProjectRoot('absent', root)
  try {
    await cli.run([
      'init',
      root,
      '--project-name',
      projectName,
      '--design-name',
      topModule,
    ])
    if (copy) {
      for (const file of files) {
        const path = location(file)
        await ensureSourceParent(root, 'rtl/' + file.relativePath)
        await withSourceDirectory(dirname(path), (dir) =>
          writeFile(join(dir, basename(path)), file.content, { flag: 'wx' }),
        )
      }
    }
    const configure = async () => {
      await cli.run(
        [
          'project',
          'apply',
          '--project',
          root,
          ...settings.flatMap((s) => ['--set', s]),
          ...(noClock || !sdcs.length ? ['--unset', 'design.sdc'] : []),
          '--no-wait',
        ],
        { cwd: root },
      )
      await createIntakeWorkspace(cli, root, 'main', intakeWorkspaceDefaults(), {
        pdkRoot: pdk,
      })
    }
    const result: DesktopRtlStudioApplyResult = draft
      ? await applyDraftTransactionally(
          { projectRoot: root, files: draft.files },
          configure,
        )
      : { written: [] }
    if (!draft) await configure()
    return { ...result, project: { projectPath: root, workspaceId: 'main' } }
  } catch (error) {
    await removeCreatedProjectRoot(root, created).catch(() => false)
    await rmdir(root).catch(() => undefined)
    throw error
  }
}
