import {
  buildWorkspaceDisplayKeyIndex,
  buildWorkspaceKnobIndex,
  workspaceParameterCatalogEntries,
  type WorkspaceCreationModel,
} from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'
import { supportsGeometryMode } from '@/utils/workspaceGeometry'

const CACHE_TTL_MS = 5 * 60 * 1000

function catalogFromModel(model: WorkspaceCreationModel) {
  const entries = workspaceParameterCatalogEntries(model.discovery).filter(
    (entry) => typeof entry.id === 'string',
  )
  const displayKeyIndex = buildWorkspaceDisplayKeyIndex(entries)
  if (supportsGeometryMode(entries)) displayKeyIndex.geometry_mode = 'geometry.mode'
  return {
    model,
    entries,
    displayKeyIndex,
    knobToParamIndex: buildWorkspaceKnobIndex(entries),
  }
}

type Catalog = ReturnType<typeof catalogFromModel>
let cached: { catalog: Catalog; at: number } | null = null
let inflight: Promise<Catalog> | null = null

export function invalidateWorkspaceParameterDisplayIndex(): void {
  cached = null
  inflight = null
}

// Only the context-free discovery request is shared. Wizard models depend on
// their flow, PDK and project inputs and must not populate this cache.
export async function loadWorkspaceParameterCatalog(options: { force?: boolean } = {}) {
  if (inflight) return inflight
  if (!options.force && cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.catalog
  }
  const request = getDesktopApi().workspaceCreationModel.get({}).then(catalogFromModel)
  inflight = request
  try {
    const catalog = await request
    if (inflight === request) cached = { catalog, at: Date.now() }
    return catalog
  } finally {
    if (inflight === request) inflight = null
  }
}
export async function loadWorkspaceParameterDisplayIndex(
  options: { force?: boolean } = {},
): Promise<Record<string, string> | null> {
  try {
    const { displayKeyIndex } = await loadWorkspaceParameterCatalog(options)
    return Object.keys(displayKeyIndex).length ? displayKeyIndex : null
  } catch {
    // The wizard falls back to its built-in mapping on older or unavailable ECC.
    return null
  }
}
