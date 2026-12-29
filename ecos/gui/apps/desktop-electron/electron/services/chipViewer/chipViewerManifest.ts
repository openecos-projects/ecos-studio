import { lstat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { isPathWithinRoot } from '../pathScope'

interface ManifestFiles {
  fileExists(path: string): boolean
  readTextFile(path: string): Promise<string>
  realPath(path: string): Promise<string>
}

const SUPPORTED_GEOMETRY_SCHEMA_VERSIONS = [1, 2] as const
const CORE_GEOMETRY_MANIFEST_FILE_KEYS = [
  'meta',
  'shapes',
  'owners',
  'payload',
  'names',
  'name_index',
  'sidmap',
] as const
const V1_REQUIRED_FILE_KEYS = [...CORE_GEOMETRY_MANIFEST_FILE_KEYS, 'view'] as const
const V1_OPTIONAL_FILE_KEYS = [
  'delta',
  'layers',
  'sites',
  'masters',
  'vias',
  'grids',
  'connectivity',
  'nets',
  'buses',
  'groups',
  'drc',
] as const
const V2_BINARY_KEYS = [
  'wires',
  'masters_geom',
  'masters_rects',
  'vias_geom',
  'vias_rects',
  'instances',
  'via_instances',
] as const
const V2_SIDECAR_KEYS = [
  'delta',
  'layers',
  'sites',
  'masters',
  'vias',
  'grids',
  'connectivity',
  'nets',
  'buses',
  'groups',
] as const
const V2_REQUIRED_FILE_KEYS = [
  ...CORE_GEOMETRY_MANIFEST_FILE_KEYS,
  ...V2_BINARY_KEYS,
  ...V2_SIDECAR_KEYS,
] as const
const V2_OPTIONAL_FILE_KEYS = ['drc'] as const
const V2_COUNT_KEYS = [
  'wire_count',
  'instance_count',
  'via_instance_count',
  'master_geom_count',
  'via_geom_count',
] as const
const CLOCK_TREE_FILE_KEYS = [
  'clock_tree_meta',
  'clock_tree_nodes',
  'clock_tree_edges',
  'clock_tree_timing',
  'clock_tree_strings',
] as const
const REQUIRED_GEOMETRY_MANIFEST_NUMBER_KEYS = [
  'shape_count',
  'owner_count',
  'payload_size',
] as const
const OPTIONAL_GEOMETRY_MANIFEST_NUMBER_KEYS = [
  'active_epoch',
  'dirty_lod_tile_count',
  'dirty_lod_rebuild_candidate_count',
  'written_side_file_count',
  'reused_side_file_count',
] as const

function parseGeometryManifestEntries(raw: string): {
  values: Map<string, string>
  duplicateKey: string | null
} {
  const values = new Map<string, string>()
  let duplicateKey: string | null = null
  for (const line of raw.split(/\r?\n/)) {
    const separatorIndex = line.indexOf('=')
    if (separatorIndex < 0) {
      continue
    }
    const key = line.slice(0, separatorIndex).trim()
    const value = line.slice(separatorIndex + 1).trim()
    if (key) {
      if (values.has(key) && duplicateKey === null) {
        duplicateKey = key
      }
      values.set(key, value)
    }
  }
  return { values, duplicateKey }
}

export function parseGeometryManifestText(raw: string): Map<string, string> {
  return parseGeometryManifestEntries(raw).values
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
    try {
      const canonical = await realPath(candidate)
      if (!isPathWithinRoot(canonical, canonicalRoot)) throw outside()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const entry = await lstat(candidate).catch((cause: NodeJS.ErrnoException) => {
        if (cause.code !== 'ENOENT') throw cause
      })
      // A dangling symlink is different from an output that has yet to be written.
      if (entry) throw outside()
      return
    }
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
  // Validate decimal strings without converting to Number (active_epoch exceeds MAX_SAFE_INTEGER).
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
  let duplicateKey: string | null
  try {
    const parsed = parseGeometryManifestEntries(await options.readTextFile(manifestPath))
    values = parsed.values
    duplicateKey = parsed.duplicateKey
  } catch (error) {
    return `manifest cannot be read: ${
      error instanceof Error ? error.message : String(error)
    }`
  }

  if (duplicateKey !== null) {
    return `duplicate manifest key: ${duplicateKey}`
  }

  if (values.size === 0) {
    return `manifest has no key/value entries: ${manifestPath}`
  }

  const schemaVersionRaw = values.get('schema_version')
  if (schemaVersionRaw === undefined || schemaVersionRaw.length === 0) {
    return 'manifest is missing schema_version'
  }
  if (!/^[0-9]+$/.test(schemaVersionRaw)) {
    return `manifest schema_version is not a non-negative integer: ${schemaVersionRaw}`
  }
  const schemaVersion = Number(schemaVersionRaw)
  if (
    !SUPPORTED_GEOMETRY_SCHEMA_VERSIONS.some((supported) => supported === schemaVersion)
  ) {
    return `manifest schema_version ${schemaVersionRaw} is unsupported; expected 1 or 2`
  }

  const isV2 = schemaVersion === 2
  if (isV2 && values.has('view')) {
    return 'manifest schema_version 2 must not contain view'
  }

  if (requireDrc && !values.get('drc')) {
    return 'manifest is missing drc'
  }

  const requiredNumberKeys = isV2
    ? [...REQUIRED_GEOMETRY_MANIFEST_NUMBER_KEYS, ...V2_COUNT_KEYS]
    : [...REQUIRED_GEOMETRY_MANIFEST_NUMBER_KEYS]

  for (const key of requiredNumberKeys) {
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

  const requiredFileKeys: readonly string[] = isV2
    ? V2_REQUIRED_FILE_KEYS
    : V1_REQUIRED_FILE_KEYS
  const optionalFileKeys: readonly string[] = isV2
    ? V2_OPTIONAL_FILE_KEYS
    : V1_OPTIONAL_FILE_KEYS

  for (const key of [...requiredFileKeys, ...optionalFileKeys]) {
    const value = values.get(key)
    if (!value) {
      if (requiredFileKeys.includes(key)) {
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

  // Validate declared display.* assets (containment + existence).
  for (const [key, value] of values.entries()) {
    if (!key.startsWith('display.')) {
      continue
    }
    if (!value) {
      return `manifest is missing ${key}`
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

  // Clock-tree extension is optional and error-isolated for missing/corrupt files,
  // but declared paths must still stay contained within the snapshot directory.
  for (const key of CLOCK_TREE_FILE_KEYS) {
    const value = values.get(key)
    if (!value) {
      continue
    }
    try {
      await resolveManifestPath(manifestPath, value, options.realPath)
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  return null
}
