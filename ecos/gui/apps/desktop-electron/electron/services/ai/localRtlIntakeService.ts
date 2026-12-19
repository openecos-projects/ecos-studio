import { designFiles, type PpaPreflight } from './ppaPreflight'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, opendir, realpath, rmdir, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { buildPhasedIntakeReport, inferRtlStructure } from '@ecos/ai-core/intake'
import { applyDraftTransactionally, validateFiles } from './draftFiles'
import type {
  DesktopRtlStudioApplyRequest,
  DesktopRtlStudioApplyResult,
  LocalRtlInspectRequest,
  LocalRtlInspectResult,
  LocalRtlCreateProjectRequest,
  LocalRtlCreateProjectResult,
} from '@ecos-studio/shared'
import type { EccCliProcess } from '../eccCli/cliProcess'
import {
  createdProjectRoot,
  removeCreatedProjectRoot,
} from '../eccCli/createdProjectRoot'
import {
  isExcludedSourceName,
  readSourceText,
  sourcePath,
  sourceRoot,
  withSourceDirectory,
} from '../studioSourcesJail'
import { ensureSourceParent, verifyRtl } from './rtlChecks'

const extensions = /\.(?:s?v|s?vh|sdc|f)$/i
const maxFile = 1024 * 1024
export async function discoverLocalRtlFiles(paths: readonly string[]) {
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
    await visit(
      path,
      paths.length === 1 && (await lstat(path)).isDirectory() ? '' : basename(path),
      0,
    )
  }
  const list = [...files.values()].sort((a, b) => a.path.localeCompare(b.path))
  if (new Set(list.map((f) => f.relativePath)).size !== list.length)
    throw Error('Duplicate RTL relative path')
  return list
}

async function inventory(paths: readonly string[]) {
  const files = []
  for (const file of await discoverLocalRtlFiles(paths)) {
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
  const files = await inventory(input.sourcePaths)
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
export async function createIntakeWorkspace(
  cli: EccRunner,
  root: string,
  id: string,
  sets: readonly string[] = [],
  range?: { from?: string; to?: string },
) {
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
      ...sets.flatMap((s) => ['--set', s]),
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
      await createIntakeWorkspace(cli, root, 'main')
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
