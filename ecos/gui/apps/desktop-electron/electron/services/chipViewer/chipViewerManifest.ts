import { lstat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { isPathWithinRoot } from '../pathScope'

interface ManifestFiles {
  fileExists(path: string): boolean
  readTextFile(path: string): Promise<string>
  realPath(path: string): Promise<string>
}

const COMMON_FILE_KEYS = [
  'meta',
  'shapes',
  'owners',
  'payload',
  'names',
  'name_index',
  'sidmap',
]
const COMMON_OPTIONAL_FILE_KEYS = [
  'delta',
  'layers',
  'sites',
  'masters',
  'vias',
  'connectivity',
  'nets',
  'buses',
  'groups',
  'drc',
] as const
const COMMON_NUMBER_KEYS = ['shape_count', 'owner_count', 'payload_size']
const GEOMETRY_SCHEMAS = {
  1: {
    requiredNumbers: COMMON_NUMBER_KEYS,
    requiredFiles: [...COMMON_FILE_KEYS, 'view'],
    optionalFiles: [...COMMON_OPTIONAL_FILE_KEYS, 'grids'],
  },
  2: {
    requiredNumbers: [
      ...COMMON_NUMBER_KEYS,
      'instance_count',
      'via_instance_count',
      'master_geom_count',
      'via_geom_count',
      'wire_count',
    ],
    requiredFiles: [
      ...COMMON_FILE_KEYS,
      'masters_geom',
      'masters_rects',
      'vias_geom',
      'vias_rects',
      'instances',
      'via_instances',
      'grids',
      'wires',
    ],
    optionalFiles: COMMON_OPTIONAL_FILE_KEYS,
  },
}
const OPTIONAL_GEOMETRY_MANIFEST_NUMBER_KEYS = [
  'active_epoch',
  'dirty_lod_tile_count',
  'dirty_lod_rebuild_candidate_count',
  'written_side_file_count',
  'reused_side_file_count',
] as const

export function parseGeometryManifestText(raw: string): Map<string, string> {
  const values = new Map<string, string>()
  for (const line of raw.split(/\r?\n/)) {
    const separatorIndex = line.indexOf('=')
    if (separatorIndex < 0) {
      continue
    }
    const key = line.slice(0, separatorIndex).trim()
    if (!key) continue
    const value = line.slice(separatorIndex + 1).trim()
    if (values.has(key)) {
      throw new Error(`duplicate geometry manifest key: ${key}`)
    }
    values.set(key, value)
  }
  return values
}

export async function assertContainedPath(
  root: string,
  path: string,
  realPath: (path: string) => Promise<string>,
  label: string,
): Promise<void> {
  const outside = () => new Error(`${label} is outside ${root}: ${path}`)
  if (!isAbsolute(path) || !isPathWithinRoot(path, root)) throw outside()

  const canonicalRoot = await realPath(root)
  let candidate = root
  for (const segment of relative(root, path).split(sep).filter(Boolean)) {
    candidate = join(candidate, segment)
    let canonical: string
    try {
      canonical = await realPath(candidate)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const entry = await lstat(candidate).catch((cause: NodeJS.ErrnoException) => {
        if (cause.code !== 'ENOENT') throw cause
      })
      if (!entry) return
      if (entry.isSymbolicLink()) throw outside()
      // ECC may have atomically published this segment since ENOENT. Retry once,
      // checking its actual destination and every remaining segment as usual.
      canonical = await realPath(candidate)
    }
    if (!isPathWithinRoot(canonical, canonicalRoot)) throw outside()
  }
}

export async function resolveManifestPath(
  manifestPath: string,
  value: string,
  realPath: (path: string) => Promise<string>,
): Promise<string> {
  const directory = dirname(manifestPath)
  if (isAbsolute(value) || value.split(/[/\\]/).includes('..')) {
    throw new Error(`manifest sidecar is outside ${directory}: ${value}`)
  }
  const path = join(directory, value)
  await assertContainedPath(directory, path, realPath, 'manifest sidecar')
  return path
}

function invalidManifestNumber(values: Map<string, string>, key: string): string | null {
  const raw = values.get(key)
  if (raw === undefined || raw.length === 0) {
    return `manifest is missing ${key}`
  }
  if (!/^[0-9]+$/.test(raw)) {
    return `manifest ${key} is not a non-negative integer: ${raw}`
  }
  return null
}

export async function findInvalidSnapshotManifest(
  manifestPath: string,
  options: ManifestFiles,
  requireDrc = false,
): Promise<string | null> {
  let values: Map<string, string>
  try {
    values = parseGeometryManifestText(await options.readTextFile(manifestPath))
  } catch (error) {
    return `manifest cannot be read: ${
      error instanceof Error ? error.message : String(error)
    }`
  }

  if (values.size === 0) {
    return `manifest has no key/value entries: ${manifestPath}`
  }

  const schemaVersion = values.get('schema_version')
  if (schemaVersion === undefined || schemaVersion.length === 0) {
    return 'manifest is missing schema_version'
  }
  if (!/^[0-9]+$/.test(schemaVersion)) {
    return `manifest schema_version is not a non-negative integer: ${schemaVersion}`
  }
  const version = Number(schemaVersion)
  if (version !== 1 && version !== 2) {
    return `manifest schema_version ${schemaVersion} is unsupported; expected 1 or 2`
  }
  if (version === 2 && values.has('view')) {
    return `manifest schema_version ${version} must not contain view`
  }
  const { requiredNumbers, requiredFiles, optionalFiles } = GEOMETRY_SCHEMAS[version]

  if (requireDrc && !values.get('drc')) {
    return 'manifest is missing drc'
  }

  for (const key of requiredNumbers) {
    const invalidNumber = invalidManifestNumber(values, key)
    if (invalidNumber) {
      return invalidNumber
    }
  }
  for (const key of OPTIONAL_GEOMETRY_MANIFEST_NUMBER_KEYS) {
    if (!values.has(key)) {
      continue
    }
    const invalidNumber = invalidManifestNumber(values, key)
    if (invalidNumber) {
      return invalidNumber
    }
  }

  const displayFiles = [...values.keys()].filter((key) => key.startsWith('display.'))
  for (const key of [...requiredFiles, ...optionalFiles, ...displayFiles]) {
    const value = values.get(key)
    if (!value) {
      if (requiredFiles.includes(key)) {
        return `manifest is missing ${key}`
      }
      continue
    }
    try {
      const path = await resolveManifestPath(manifestPath, value, options.realPath)
      if (!options.fileExists(path)) {
        return `manifest ${key} file does not exist: ${path}`
      }
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  return null
}
