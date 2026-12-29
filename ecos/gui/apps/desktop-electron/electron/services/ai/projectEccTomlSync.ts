import { randomUUID } from 'node:crypto'
import { rename, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { parse } from 'smol-toml'
import type {
  DesktopRtlFile,
  DesktopRtlStudioProjectSyncConfig,
  DesktopRtlStudioEccTomlPreview,
} from '@ecos-studio/shared'
import { PROJECT_MAX_BYTES } from '../eccCli/persistedState'
import { sha256 } from '../rtlPatch'
import { missing, readSourceText } from '../studioSourcesJail'
import type { EccRunner } from './localRtlIntakeService'
import { validateFiles } from './draftFiles'
import { hasTestbenchModule } from './rtlStudioGuard'
import {
  captureRoot,
  directRtlIdentityKey,
  displayRtlPaths,
  type RootIdentity,
  verifyRoot,
  verifyFileVersion,
  withProjectDirectory,
  maxSourceBytes,
  expandProjectEntries,
  effectiveDesign,
  inheritedDesignFields,
  filelist,
  projectScope,
  readOptionalText,
  hasDynamicPathExpansion,
} from './projectSources'

type Plan = DesktopRtlStudioEccTomlPreview & {
  manifestSha256: string
  appendOnly: boolean
  filelistSha256s: Record<string, string>
  filelistEntries: string[]
  draftPaths: ReadonlySet<string>
  filelistCovered: string[]
  directRtlIdentities: string[]
  sets: string[]
  unsets: string[]
  setValues: Record<string, unknown>
}
const identifier = /^[a-zA-Z_][\w$]*$/

async function planChanges(
  project: RootIdentity,
  files: readonly DesktopRtlFile[],
  config: DesktopRtlStudioProjectSyncConfig,
  content: string | undefined,
  { allowed, manifest, manifestSha256 }: Awaited<ReturnType<typeof projectScope>>,
): Promise<Plan> {
  const { root } = project
  validateFiles(files)
  if (
    typeof config.topModule !== 'string' ||
    !identifier.test(config.topModule) ||
    (config.clockPort != null &&
      (typeof config.clockPort !== 'string' || !identifier.test(config.clockPort))) ||
    (config.testbenchPath !== undefined &&
      (typeof config.testbenchPath !== 'string' ||
        !/\.s?v$/i.test(config.testbenchPath) ||
        !files.some(
          (f) => f.path === config.testbenchPath && hasTestbenchModule(f.content),
        ))) ||
    (config.noClock !== undefined && typeof config.noClock !== 'boolean') ||
    (config.syncEccToml !== undefined && typeof config.syncEccToml !== 'boolean')
  )
    throw Error('Invalid project sync settings')
  const current = effectiveDesign(content ?? '', manifest)
  if (files.some((f) => !allowed(f.path)))
    throw Error('Expected project sources outside workspace outputs')
  const bench = config.testbenchPath && resolve(root, config.testbenchPath)
  const exists = content !== undefined
  const syncing = exists && config.syncEccToml !== false
  if (syncing && current.rtl.some(hasDynamicPathExpansion))
    throw Error('Cannot safely inspect dynamic RTL path declaration')
  const filelistSha256s: Record<string, string> = {}
  const filelistEntries = current.rtl.filter((path) => filelist.test(path))
  const draftPaths = new Set(files.map((file) => file.path))
  const filelistCovered = await expandProjectEntries(
    project,
    filelistEntries,
    allowed,
    syncing ? filelistSha256s : undefined,
    draftPaths,
  )
  const seen = new Set(Array.from(filelistCovered, (path) => 'project:' + path))
  const directRtlIdentities: string[] = []
  const nextRtlFiles: string[] = []
  for (const path of current.rtl) {
    const key = await directRtlIdentityKey(project, path, allowed)
    directRtlIdentities.push(key)
    if (seen.has(key)) continue
    seen.add(key)
    nextRtlFiles.push(path)
  }
  const appendOnly = current.hasExplicitRtl && nextRtlFiles.length === current.rtl.length
  const addedRtlFiles: string[] = []
  for (const { path, content } of files) {
    const key = 'project:' + path
    if (
      !/\.s?v$/i.test(path) ||
      resolve(root, path) === bench ||
      seen.has(key) ||
      hasTestbenchModule(content)
    )
      continue
    seen.add(key)
    addedRtlFiles.push(path)
    nextRtlFiles.push(path)
  }
  const nextTopModule = config.topModule
  const nextClockPort = config.noClock
    ? null
    : config.clockPort === undefined
      ? current.clockPort
      : config.clockPort
  const nextNoClock = config.noClock ?? current.noClock
  const setValues: Record<string, unknown> = {}
  const unsets: string[] = []
  const rtlChanged = !isDeepStrictEqual(current.rtl, nextRtlFiles)
  const topChanged = nextTopModule !== current.top
  const clockChanged =
    nextNoClock !== current.noClock || nextClockPort !== current.clockPort
  if (syncing && (topChanged || rtlChanged || clockChanged)) {
    // ECC validates the edited TOML alone and rebuilds base_design from it.
    // Preserve inherited declarations on every edit, but leave no-ops alone.
    for (const { key, value } of inheritedDesignFields(current, manifest, root))
      setValues[key] = value
    if (topChanged || !current.hasExplicitTop) setValues['design.top'] = nextTopModule
    if (rtlChanged || (!current.hasExplicitRtl && nextRtlFiles.length))
      setValues['design.rtl'] = nextRtlFiles
    if (nextNoClock !== current.noClock) setValues['flow.no_clock'] = nextNoClock
    if (
      nextClockPort &&
      !current.hasExplicitNonEmptySdc &&
      (nextClockPort !== current.clockPort || !current.hasExplicitClockPort)
    )
      setValues['design.clock_port'] = nextClockPort
    else if (nextClockPort === null && current.hasExplicitClockPort)
      unsets.push('design.clock_port')
  }
  const sets = Object.entries(setValues).map(
    ([key, value]) =>
      key + '=' + (typeof value === 'string' ? value : JSON.stringify(value)),
  )
  return {
    exists,
    appendOnly,
    filelistSha256s,
    filelistEntries,
    draftPaths,
    filelistCovered: [...filelistCovered].sort(),
    directRtlIdentities,
    manifestSha256,
    eccTomlSha256: content === undefined ? null : sha256(content),
    willSync: config.syncEccToml !== false && !!(sets.length + unsets.length),
    sets,
    unsets,
    currentTopModule: current.top,
    nextTopModule,
    currentRtlFiles: current.rtl,
    nextRtlFiles,
    addedRtlFiles,
    clockPort: nextClockPort,
    noClock: nextNoClock,
    setValues,
  }
}

export async function planProjectEccTomlSync(
  projectRoot: string | RootIdentity,
  files: readonly DesktopRtlFile[],
  config: DesktopRtlStudioProjectSyncConfig,
) {
  const project = await captureRoot(projectRoot)
  const scope = await projectScope(project)
  return planChanges(
    project,
    files,
    config,
    (await readOptionalText(project, 'ecc.toml'))?.content,
    scope,
  )
}

// Restrict edits to ordinary table assignments. Validate the entire document
// afterwards so quoted keys or multiline strings cannot redirect an edit.
function surgicalUpdate(content: string, plan: Plan) {
  const expected = parse(content) as Record<string, Record<string, unknown>>
  const newline = content.includes('\r\n') ? '\r\n' : '\n'
  const lines = content.split(/\r?\n/)
  for (const key of [...Object.keys(plan.setValues), ...plan.unsets]) {
    const [section, name] = key.split('.')
    const value = plan.setValues[key]
    const table = (expected[section] ??= {})
    if (value == null) delete table[name]
    else table[name] = value
    const header = new RegExp('^\\s*\\[\\s*' + section + '\\s*\\]\\s*(?:#.*)?$')
    let start = lines.findIndex((line) => header.test(line))
    if (start < 0) {
      start = lines.length
      lines.push('[' + section + ']', '')
    }
    const assignment = new RegExp('^(\\s*' + name + '\\s*=\\s*)')
    let index = start + 1
    while (
      index < lines.length &&
      !/^\s*\[/.test(lines[index]) &&
      !assignment.test(lines[index])
    )
      index++
    const prefix = lines[index]?.match(assignment)?.[1]
    if (!prefix) {
      if (value != null) lines.splice(start + 1, 0, name + ' = ' + JSON.stringify(value))
      continue
    }
    // An RTL array may span lines and contain quoted '#' and ']' characters.
    let end = index
    let suffix = ''
    const comments: string[] = []
    for (;;) {
      const body = lines[end].slice(end === index ? prefix.length : 0)
      const masked = body.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, (s) =>
        ' '.repeat(s.length),
      )
      const comment = masked.indexOf('#')
      const code = comment < 0 ? masked : masked.slice(0, comment)
      if (!lines[index].slice(prefix.length).startsWith('[') || code.includes(']')) {
        suffix = comment < 0 ? '' : ' ' + body.slice(comment)
        break
      }
      if (comment >= 0) comments.push(body.slice(comment))
      if (++end >= lines.length) throw Error('Unsupported design.rtl declaration')
    }
    lines.splice(
      index,
      end - index + 1,
      ...comments,
      value == null ? suffix : prefix + JSON.stringify(value) + suffix,
    )
  }
  const updated = lines.join(newline)
  if (!isDeepStrictEqual(parse(updated), expected)) throw Error('Unsafe ecc.toml edit')
  return updated
}

type Snapshot = NonNullable<Awaited<ReturnType<typeof readOptionalText>>>
async function replaceToml(
  project: RootIdentity,
  expected: Snapshot,
  content: string,
  hooks?: { verifyInputs?: () => Promise<void>; afterStage?: () => Promise<void> },
) {
  return withProjectDirectory(project, project.root, async (dir, verify) => {
    const path = join(dir, 'ecc.toml')
    const stage = join(dir, '.studio-source-' + randomUUID())
    await writeFile(stage, content, { flag: 'wx', mode: expected.stat.mode & 0o777 })
    try {
      const staged = await readSourceText(stage, maxSourceBytes, verify)
      const current = await readSourceText(path, maxSourceBytes, verify)
      if (
        staged.content !== content ||
        current.content !== expected.content ||
        current.stat.dev !== expected.stat.dev ||
        current.stat.ino !== expected.stat.ino
      )
        throw Error('FILE_CONTENT_CHANGED')
      await hooks?.afterStage?.()
      await hooks?.verifyInputs?.()
      await verify()
      await verifyFileVersion(path, current.stat)
      await rename(stage, path)
      return staged
    } finally {
      await unlink(stage).catch((e) => {
        if (!missing(e)) throw e
      })
    }
  })
}

function applyFailure(error: unknown) {
  const failure = error as {
    exitCode?: number
    stderr?: string
    stdout?: string
    message?: string
    code?: string
  }
  const busy = [failure?.code, failure?.message, failure?.stdout, failure?.stderr]
    .join(' ')
    .match(/\b(project_busy|workspace_busy)\b/)?.[1]
  return Error(
    busy ?? (failure?.exitCode === 20 ? 'project_busy' : 'ECC project apply failed'),
  )
}

function matchesHash(expected: unknown, actual: string) {
  return typeof expected === 'string' && expected.toLowerCase() === actual
}

function checkReviewedFilelists(
  expected: Record<string, string> | undefined,
  actual: Record<string, string>,
) {
  if (expected === undefined && !Object.keys(actual).length) return
  if (
    !expected ||
    typeof expected !== 'object' ||
    Array.isArray(expected) ||
    Object.keys(expected).length !== Object.keys(actual).length ||
    Object.entries(actual).some(
      ([path, hash]) =>
        !Object.hasOwn(expected, path) || !matchesHash(expected[path], hash),
    )
  )
    throw Error('FILE_CONTENT_CHANGED')
}

async function verifyInputs(
  project: RootIdentity,
  plan: Plan,
  allowed: (path: string) => boolean,
) {
  await verifyRoot(project)
  // A directory traversed before ".." may have become a symlink since
  // planning. Replay the original declarations, including nested lists.
  const actual: Record<string, string> = {}
  const nextCovered = await expandProjectEntries(
    project,
    plan.filelistEntries,
    allowed,
    actual,
    plan.draftPaths,
  )
  checkReviewedFilelists(plan.filelistSha256s, actual)
  if (!isDeepStrictEqual([...nextCovered].sort(), plan.filelistCovered))
    throw Error('FILE_CONTENT_CHANGED')
  const nextDirectIdentities: string[] = []
  for (const path of plan.currentRtlFiles)
    nextDirectIdentities.push(await directRtlIdentityKey(project, path, allowed))
  if (!isDeepStrictEqual(nextDirectIdentities, plan.directRtlIdentities))
    throw Error('FILE_CONTENT_CHANGED')
  const toml = await readOptionalText(project, 'ecc.toml')
  if (!toml || sha256(toml.content) !== plan.eccTomlSha256)
    throw Error('FILE_CONTENT_CHANGED')
  const manifest = await readOptionalText(project, 'project.json', PROJECT_MAX_BYTES)
  if (!manifest || sha256(manifest.content) !== plan.manifestSha256)
    throw Error('FILE_CONTENT_CHANGED')
  await verifyRoot(project)
}

export async function syncProjectEccToml(
  projectRoot: string | RootIdentity,
  files: readonly DesktopRtlFile[],
  config: DesktopRtlStudioProjectSyncConfig,
  cli?: EccRunner,
  hooks?: { afterStage?: () => Promise<void> },
): Promise<{
  synced: boolean
  topModule?: string
  rtlFiles?: string[]
  rollback: () => Promise<void>
}> {
  const skipped = { synced: false, rollback: async () => {} }
  const project = await captureRoot(projectRoot)
  const { root } = project
  const scope = await projectScope(project)
  const original = await readOptionalText(project, 'ecc.toml')
  if (config.syncEccToml === false) return skipped
  if (!original) {
    if (config.expectedEccTomlSha256 !== undefined) throw Error('FILE_CONTENT_CHANGED')
    return skipped
  }
  if (
    !matchesHash(config.expectedEccTomlSha256, sha256(original.content)) ||
    !matchesHash(config.expectedManifestSha256, scope.manifestSha256)
  )
    throw Error('FILE_CONTENT_CHANGED')
  const plan = await planChanges(project, files, config, original.content, scope)
  checkReviewedFilelists(config.expectedFilelistSha256s, plan.filelistSha256s)
  if (!plan.willSync) return skipped
  const synced = {
    synced: true,
    topModule: config.topModule,
    rtlFiles: displayRtlPaths(root, plan.nextRtlFiles),
  }
  // ECC owns its lock and both configuration files. Only a missing executable
  // permits a direct edit. A rejected command must never trigger a restore.
  if (cli) {
    // A failed precondition (including ENOENT) is never a missing executable.
    let checkingInputs = false
    const beforeSpawn = async () => {
      checkingInputs = true
      await verifyInputs(project, plan, scope.allowed)
      checkingInputs = false
    }
    let outcome
    try {
      outcome = await cli.run(
        [
          'project',
          'apply',
          '--project',
          root,
          // ECC merges additions under its manifest lock. A full replacement
          // is needed only to materialize inherited RTL or remove overlaps.
          ...plan.sets.flatMap((s) =>
            plan.appendOnly && s.startsWith('design.rtl=')
              ? plan.addedRtlFiles.flatMap((path) => ['--add-rtl', path])
              : ['--set', s],
          ),
          ...plan.unsets.flatMap((u) => ['--unset', u]),
          '--no-wait',
        ],
        { cwd: root, beforeSpawn },
      )
    } catch (error) {
      if (checkingInputs) throw error
      if (!missing(error)) throw applyFailure(error)
      outcome = null
    }
    if (outcome !== null) {
      await verifyRoot(project)
      if (outcome?.exitCode !== 0) throw applyFailure(outcome)
      return { ...synced, rollback: skipped.rollback }
    }
  }
  const updated = surgicalUpdate(original.content, plan)
  const published = await replaceToml(project, original, updated, {
    afterStage: hooks?.afterStage,
    verifyInputs: () => verifyInputs(project, plan, scope.allowed),
  })
  return {
    ...synced,
    rollback: async () => {
      await replaceToml(project, published, original.content)
    },
  }
}
