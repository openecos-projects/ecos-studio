import { lstat, realpath } from 'node:fs/promises'
import {
  basename,
  dirname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
  sep,
  win32,
} from 'node:path'
import { parse } from 'smol-toml'
import { inferRtlStructure } from '@ecos/ai-core/intake'
import type { DesktopRtlFile, ProjectManifest } from '@ecos-studio/shared'
import { sha256 } from '../rtlPatch'
import { PROJECT_MAX_BYTES, projectManifestFromRaw } from '../eccCli/persistedState'
import { isPathWithinRoot, resolveWorkspaceFilesystemPath } from '../pathScope'
import {
  missing,
  readSourceText,
  sourcePath,
  sourceRoot,
  withSourceDirectory,
} from '../studioSourcesJail'

export const maxSourceBytes = 128 * 1024
export const testbenchName = /(?:^|[_.\\/])(?:tb|testbench|test_bench|sim)(?:[_.\\/]|$)/i
export const filelist = /\.(?:f|fl|filelist)[\\/]*$/i

export type RootIdentity = Readonly<{
  root: string
  dev: number
  ino: number
  excludedWorkspaces?: readonly string[]
}>

export async function verifyRoot(identity: RootIdentity) {
  const { root, dev, ino } = identity
  const stat = await lstat(root)
  if (
    !stat.isDirectory() ||
    stat.dev !== dev ||
    stat.ino !== ino ||
    (await realpath(root)) !== root
  )
    throw Error('Project root changed')
}

// Only resolve a user path once. Further calls carry the original identity,
// including across model requests and ECC invocations.
export async function captureRoot(project: string | RootIdentity): Promise<RootIdentity> {
  if (typeof project !== 'string') {
    await verifyRoot(project)
    return project
  }
  const root = await sourceRoot(project)
  const { dev, ino } = await lstat(root)
  const identity = { root, dev, ino }
  await verifyRoot(identity)
  return identity
}

export async function withProjectDirectory<T>(
  project: RootIdentity,
  path: string,
  operation: (directory: string, verify: () => Promise<void>) => Promise<T>,
) {
  await verifyRoot(project)
  return withSourceDirectory(path, async (dir, verifyDirectory) => {
    const verify = async () => {
      await verifyRoot(project)
      await verifyDirectory()
    }
    await verify()
    return operation(dir, verify)
  })
}

// Recheck the directory entry after reading its contents, immediately before
// replacing or removing it. A concurrent editor can swap in identical bytes.
export async function verifyFileVersion(
  path: string,
  expected: { dev: number; ino: number; ctimeMs: number },
) {
  const current = await lstat(path)
  if (
    !current.isFile() ||
    current.dev !== expected.dev ||
    current.ino !== expected.ino ||
    current.ctimeMs !== expected.ctimeMs
  )
    throw Error('FILE_CONTENT_CHANGED')
}

export async function readOptionalText(
  project: RootIdentity,
  path: string,
  limit = maxSourceBytes,
) {
  const absolute = join(project.root, sourcePath(path))
  try {
    return await withProjectDirectory(project, dirname(absolute), (d, verify) =>
      readSourceText(join(d, basename(absolute)), limit, verify),
    )
  } catch (error) {
    if (!missing(error)) throw error
    await verifyRoot(project)
    return null
  }
}

export async function workspaceOutputs(root: string, destinations: readonly string[]) {
  const paths = new Set<string>()
  for (const destination of destinations) {
    const effective = await resolveWorkspaceFilesystemPath(root, destination)
    paths.add(effective)
    const logical = resolve(root, destination)
    if (logical === effective) continue
    paths.add(logical)
    const canonical = await realpath(logical).catch(() => null)
    if (canonical) paths.add(canonical)
  }
  return [...paths]
}

function declaredOutputs(root: string, manifest: ProjectManifest) {
  return workspaceOutputs(
    root,
    manifest.workspaces.map((ws) => ws.workspace_path),
  )
}

async function regularManifest(dir: string) {
  const info = await lstat(join(dir, 'project.json')).catch((error) => {
    if (!missing(error)) throw error
    return null
  })
  return info?.isFile()
}

async function rejectManagedRoot(project: RootIdentity) {
  const { root } = project
  for (let dir = dirname(root); ; dir = dirname(dir)) {
    if (await regularManifest(dir)) {
      const { content } = await readSourceText(
        join(dir, 'project.json'),
        PROJECT_MAX_BYTES,
        () => verifyRoot(project),
      )
      // A workspace can contain a local manifest, so check every ancestor,
      // including the ones above any unrelated nested project.
      const raw = JSON.parse(content)
      if (Array.isArray(raw?.workspaces)) {
        const owner = projectManifestFromRaw(raw, dir)
        const outputs = await declaredOutputs(dir, owner)
        if (outputs.some((output) => isPathWithinRoot(root, output)))
          throw Error('Workspace outputs cannot be project roots')
      }
    }
    if (dirname(dir) === dir) break
  }
}

export async function projectScope(input: string | RootIdentity) {
  const project = await captureRoot(input)
  const { root } = project
  await rejectManagedRoot(project)
  const { manifest, manifestSha256 } = await withProjectDirectory(
    project,
    root,
    async (dir, verify) => {
      if (!(await regularManifest(dir)))
        throw Error('Expected a regular project.json manifest')
      const { content } = await readSourceText(
        join(dir, 'project.json'),
        PROJECT_MAX_BYTES,
        verify,
      )
      const raw = JSON.parse(content)
      // Presentation replaces root_path. Validate ownership on the very same
      // snapshot before projecting it, without reopening the manifest.
      if (
        typeof raw?.root_path !== 'string' ||
        !raw.root_path.trim() ||
        (await realpath(raw.root_path).catch(() => null)) !== root
      )
        throw Error('Project Manifest is invalid.')
      return {
        manifest: projectManifestFromRaw(raw, root),
        manifestSha256: sha256(content),
      }
    },
  )
  const declaredWorkspaceRoots = await declaredOutputs(root, manifest)
  const outputs = [
    ...declaredWorkspaceRoots,
    ...(await workspaceOutputs(root, project.excludedWorkspaces ?? [])),
  ]
  // Candidate paths go through the no-symlink source jail, including when
  // the file doesn't exist yet. Exclude both spellings of each output.
  const allowed = (path: string) => {
    const absolute = resolve(root, path)
    return !outputs.some((output) => isPathWithinRoot(absolute, output))
  }
  if (!allowed(root)) throw Error('Workspace outputs cannot be project roots')
  await verifyRoot(project)
  return { manifest, manifestSha256, allowed, declaredWorkspaceRoots }
}

export function isBench(file: DesktopRtlFile) {
  return (
    testbenchName.test(file.path) ||
    inferRtlStructure([file]).testbenchFiles.includes(file.path)
  )
}

function foreignAbsolutePath(entry: string) {
  return sep === '/' && win32.isAbsolute(entry) && !entry.startsWith('/')
}

export function displayRtlPaths(root: string, entries: string[]) {
  return entries.map((entry) => {
    const absolute = resolve(root, entry)
    if (!isPathWithinRoot(absolute, root) || foreignAbsolutePath(entry))
      return '<external>/' + win32.basename(entry)
    if (!isAbsolute(entry) && /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(entry))
      return entry.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '')
    return relative(root, absolute).split(sep).join('/')
  })
}

export async function assertOutsideWorkspaces(
  project: RootIdentity,
  paths: readonly string[],
) {
  const { allowed } = await projectScope(project)
  if (!paths.every((path) => allowed(sourcePath(path))))
    throw Error('Expected project sources outside workspace outputs')
}

export function hasDynamicPathExpansion(entry: string): boolean {
  const trimmed = entry.trim()
  return (
    trimmed.startsWith('~') ||
    /\$(?:\w+|\{[^}]*\}|\([^)]*\))/.test(trimmed) ||
    /%[^%]+%/.test(trimmed)
  )
}

const unsafeFilelist = 'Cannot safely inspect RTL filelist'
const asciiRecordSeparators = '\x1c\x1d\x1e'
const eccLineBreak = new RegExp(
  '\r\n|[\r\n\v\f' + asciiRecordSeparators + '\x85\u2028\u2029]',
)
// Python str.isspace() includes the ASCII separators and excludes the BOM.
const eccWhitespace = new RegExp(
  '[\t\n\v\f\r ' +
    asciiRecordSeparators +
    '\x1f\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]',
)
export function pythonTrim(value: string) {
  let start = 0
  let end = value.length
  while (start < end && eccWhitespace.test(value[start])) start++
  while (end > start && eccWhitespace.test(value[end - 1])) end--
  return value.slice(start, end)
}

function ambiguousWhitespace(value: string) {
  return value.includes('\ufeff') || value.includes('\x1f')
}

// Mirror ECC's splitlines, token-leading quotes and inline comments. An
// unquoted path is the entire remaining line, including internal whitespace.
function parseEccFilelistEntries(content: string, strict: boolean) {
  const entries: string[] = []
  for (const raw of content.split(eccLineBreak)) {
    if (strict && ambiguousWhitespace(raw)) throw Error(unsafeFilelist)
    let line = pythonTrim(raw)
    if (!line || /^(?:#|\/\/|\x60|\+)/.test(line)) continue
    if (line.startsWith('-')) {
      if (strict && /^-[fvy]$/i.test(line.split(eccWhitespace, 1)[0]))
        throw Error(unsafeFilelist)
      continue
    }
    let quote = ''
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (quote) {
        if (ch === quote) quote = ''
      } else if (ch === '#' || line.startsWith('//', i)) {
        line = pythonTrim(line.slice(0, i))
        break
      } else if ((ch === '"' || ch === "'") && (!i || eccWhitespace.test(line[i - 1]))) {
        quote = ch
      }
    }
    if (line.length >= 2 && /^['"]/.test(line) && line.endsWith(line[0]))
      line = line.slice(1, -1)
    if (line) entries.push(line)
  }
  return entries
}

// ECC follows directory links before "..". Never collapse an unverified
// component: the resulting spelling could bind a different file altogether.
async function resolveProjectEntry(
  project: RootIdentity,
  base: string,
  entry: string,
  allowed: (path: string) => boolean,
  mode: 'direct' | 'sync' | 'discover',
  draftPaths?: ReadonlySet<string>,
) {
  const strict = mode === 'sync'
  if (strict && ambiguousWhitespace(entry)) throw Error(unsafeFilelist)
  if (hasDynamicPathExpansion(entry)) {
    if (strict) throw Error('Cannot safely inspect dynamic RTL path declaration')
    return null
  }
  function unsafe() {
    if (strict && filelist.test(entry)) throw Error(unsafeFilelist)
    return null
  }
  const { root } = project
  if (foreignAbsolutePath(entry) || (sep === '/' && entry.includes('\\'))) return unsafe()
  let current = base
  let raw = entry
  if (isAbsolute(entry)) {
    if (entry !== root && !entry.startsWith(root + sep)) return unsafe()
    current = root
    raw = entry.slice(root.length)
  }
  await verifyRoot(project)
  const segments = raw.split(/[\\/]+/)
  for (const [i, segment] of segments.entries()) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      current = dirname(current)
      if (!isPathWithinRoot(current, root)) return unsafe()
      continue
    }
    const next = join(current, segment)
    if (!allowed(relative(root, next).split(sep).join('/'))) return unsafe()
    const last = i === segments.length - 1
    const info = await lstat(next).catch((error) => {
      if (!missing(error)) throw error
      return null
    })
    if (!info) {
      if (!last) return unsafe()
      if (strict && filelist.test(entry)) throw Error('FILE_CONTENT_CHANGED')
      // Preview can create a source already declared by the list. Count only
      // that supplied leaf for deduplication, never a missing directory or list.
      if (
        mode !== 'direct' &&
        !draftPaths?.has(relative(root, next).split(sep).join('/'))
      )
        return null
    } else if (info.isSymbolicLink() || (!last && !info.isDirectory())) {
      return unsafe()
    }
    current = next
  }
  await verifyRoot(project)
  const path = relative(root, current).split(sep).join('/')
  if (
    !path ||
    !isPathWithinRoot(current, root) ||
    !allowed(path) ||
    (mode !== 'direct' && path.toLowerCase().split('/').includes('config'))
  )
    return unsafe()
  return { absolute: current, path }
}

// Only a link-free spelling can be compared to a submitted project path.
// Parent traversal is deliberately opaque even if the link target exists today.
export async function directRtlIdentityKey(
  project: RootIdentity,
  entry: string,
  allowed: (path: string) => boolean,
): Promise<string> {
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(entry)) return 'raw:' + entry
  const resolved = await resolveProjectEntry(
    project,
    project.root,
    entry,
    allowed,
    'direct',
  )
  return resolved ? 'project:' + resolved.path : 'raw:' + entry
}

// Declarations can reference external dependencies. Keep their spelling in TOML,
// but only open filelists and sources that resolve inside this project.
export async function expandProjectEntries(
  project: RootIdentity,
  entries: readonly string[],
  allowed: (path: string) => boolean,
  filelistSha256s?: Record<string, string>,
  draftPaths?: ReadonlySet<string>,
) {
  const { root } = project
  const paths = new Set<string>()
  const visited = new Set<string>()
  const strict = filelistSha256s !== undefined
  async function visit(entry: string, base: string) {
    const resolved = await resolveProjectEntry(
      project,
      base,
      entry,
      allowed,
      strict ? 'sync' : 'discover',
      draftPaths,
    )
    if (!resolved) return
    const { path, absolute } = resolved
    if (filelist.test(path)) {
      if (visited.has(path)) return
      if (visited.size >= 64) throw Error('Too many RTL filelists')
      visited.add(path)
      const list = await readOptionalText(project, path)
      if (!list) {
        if (filelistSha256s) throw Error('FILE_CONTENT_CHANGED')
        return
      }
      if (filelistSha256s) filelistSha256s[path] = sha256(list.content)
      for (const child of parseEccFilelistEntries(list.content, strict))
        await visit(child, dirname(absolute))
    } else if (/\.s?vh?$/i.test(path)) {
      paths.add(sourcePath(path))
      if (paths.size > 4096) throw Error('Too many project sources')
    }
  }
  for (const entry of entries) await visit(entry, root)
  return paths
}

export function parseDesign(content: string) {
  const doc = parse(content)
  const design = (doc.design ?? {}) as Record<string, unknown>
  const pdk = (doc.pdk ?? {}) as Record<string, unknown>
  const flow = (doc.flow ?? {}) as Record<string, unknown>
  const raw = design.rtl ?? []
  const rtl = typeof raw === 'string' ? [raw] : raw
  if (!Array.isArray(rtl) || !rtl.every((x) => typeof x === 'string' && x.trim()))
    throw Error('Invalid design.rtl')
  return {
    hasExplicitName: Object.hasOwn(design, 'name'),
    hasExplicitRtl: Object.hasOwn(design, 'rtl'),
    hasExplicitTop: Object.hasOwn(design, 'top'),
    hasExplicitClockPort: Object.hasOwn(design, 'clock_port'),
    hasExplicitFrequencyMhz: Object.hasOwn(design, 'frequency_mhz'),
    hasExplicitNetlist: Object.hasOwn(design, 'netlist'),
    hasExplicitGoldenNetlist: Object.hasOwn(design, 'golden_netlist'),
    hasExplicitDef: Object.hasOwn(design, 'def'),
    hasExplicitSdc: Object.hasOwn(design, 'sdc'),
    hasExplicitNonEmptySdc: typeof design.sdc === 'string' && !!design.sdc.trim(),
    hasExplicitSpef: Object.hasOwn(design, 'spef'),
    hasExplicitPdkName: Object.hasOwn(pdk, 'name'),
    hasExplicitPdkRoot: Object.hasOwn(pdk, 'root'),
    hasExplicitNoClock: Object.hasOwn(flow, 'no_clock'),
    rtl: rtl as string[],
    top: typeof design.top === 'string' ? design.top : null,
    clockPort: typeof design.clock_port === 'string' ? design.clock_port : null,
    noClock: typeof flow.no_clock === 'boolean' ? flow.no_clock : undefined,
  }
}

const preservationError = 'Cannot preserve inherited project configuration in ecc.toml'

function inheritedString(value: unknown) {
  if (value == null) return null
  if (typeof value !== 'string' || /[\r\n]/.test(value) || value.includes('\0'))
    throw Error(preservationError)
  return value.trim() || null
}

function inheritedPath(raw: unknown) {
  if (raw == null || raw === '') return null
  if (
    typeof raw !== 'string' ||
    /[\r\n]/.test(raw) ||
    raw.includes('\0') ||
    pythonTrim(raw) !== raw ||
    hasDynamicPathExpansion(raw)
  )
    throw Error(preservationError)
  return raw
}

// ECC normalizes relative manifest design paths before following links.
// Explicit TOML paths and the manifest's pdk.root bypass that step.
function inheritedNormalizedDesignPath(raw: unknown, projectRoot: string) {
  const value = inheritedPath(raw)
  if (!value || isAbsolute(value) || foreignAbsolutePath(value)) return value
  const absolute = resolve(projectRoot, value)
  const normalized = isPathWithinRoot(absolute, projectRoot)
    ? relative(projectRoot, absolute).split(sep).join('/')
    : absolute
  if (
    !normalized ||
    pythonTrim(normalized) !== normalized ||
    hasDynamicPathExpansion(normalized)
  )
    throw Error(preservationError)
  return normalized
}

function inheritedFrequency(value: unknown) {
  if (value == null) return null
  if (typeof value === 'string') {
    const raw = value.trim()
    if (!raw) return null
    if (!/^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw))
      throw Error(preservationError)
    value = Number(raw)
  }
  if (value === 0) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
    throw Error(preservationError)
  return value
}

export function effectiveDesign(content: string, manifest: ProjectManifest) {
  const design = parseDesign(content)
  const base = manifest.base_design
  if (!design.hasExplicitRtl) {
    if (base.rtl_list != null && !Array.isArray(base.rtl_list))
      throw Error(preservationError)
    if (base.rtl_list?.length) {
      for (const path of base.rtl_list) {
        if (!inheritedString(path)) throw Error(preservationError)
      }
      design.rtl = base.rtl_list
    } else {
      const origin = inheritedString(base.origin_verilog)
      design.rtl = origin ? [origin] : []
    }
  }
  if (!design.hasExplicitTop) design.top = inheritedString(base.top_module)
  if (!design.hasExplicitNonEmptySdc && !design.hasExplicitClockPort)
    design.clockPort = inheritedString(base.clock)
  return design
}

// Only an actual TOML edit materializes these fields. Read-only discovery
// and no-op plans need neither their values nor their stricter validation.
export function inheritedDesignFields(
  design: ReturnType<typeof effectiveDesign>,
  manifest: ProjectManifest,
  projectRoot: string,
) {
  const base = manifest.base_design as ProjectManifest['base_design'] &
    Record<string, unknown>
  const inheritedFields: Array<{ key: string; value: string | number }> = []
  function inherit(
    key: string,
    explicit: boolean,
    raw: unknown,
    convert = (value: unknown) => inheritedNormalizedDesignPath(value, projectRoot),
  ) {
    if (explicit) return
    const value = convert(raw)
    if (value) inheritedFields.push({ key, value })
  }
  inherit('design.name', design.hasExplicitName, manifest.design_name, inheritedString)
  inherit('design.netlist', design.hasExplicitNetlist, base.netlist)
  inherit('design.golden_netlist', design.hasExplicitGoldenNetlist, base.golden_netlist)
  inherit('design.def', design.hasExplicitDef, base.origin_def)
  inherit('design.sdc', design.hasExplicitSdc, base.sdc)
  inherit('design.spef', design.hasExplicitSpef, base.spef)
  inherit('pdk.name', design.hasExplicitPdkName, base.pdk, inheritedString)
  inherit('pdk.root', design.hasExplicitPdkRoot, base.pdk_root, (raw) => {
    const value = inheritedPath(raw)
    // Check for exposed whitespace without rewriting the PDK's link traversal.
    if (value && !isAbsolute(value)) {
      const normalized = normalize(value)
      if (pythonTrim(normalized) !== normalized) throw Error(preservationError)
    }
    return value
  })
  if (!design.hasExplicitNonEmptySdc && !design.hasExplicitFrequencyMhz) {
    const params = base.parameters
    const legacy =
      params && typeof params === 'object' && !Array.isArray(params)
        ? params.frequency_max
        : undefined
    const frequency = inheritedFrequency(base.frequency_mhz ?? legacy)
    if (frequency !== null)
      inheritedFields.push({ key: 'design.frequency_mhz', value: frequency })
  }
  return inheritedFields
}
