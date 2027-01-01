import type { GeometryMode } from '../types/workspace.ts'

/** Studio defaults for new backend workspaces. */
export const WORKSPACE_FLOW_DEFAULTS = {
  geometry_mode: 'eager',
  replay_enabled: true,
  clock_tree: true,
  sta_max_parallel_corners: 5,
} as const

function setting(
  params: Record<string, unknown>,
  displayKey: string,
  group: string,
  name: string,
) {
  if (params[displayKey] !== undefined) return params[displayKey]
  const dotted = params[`${group}.${name}`]
  if (dotted !== undefined) return dotted
  const section = params[group]
  return section && typeof section === 'object'
    ? (section as Record<string, unknown>)[name]
    : undefined
}

/** Resolve one layer before merging it with inherited settings. A projection may include both keys. */
export function normalizeGeometryMode(
  params: Record<string, unknown>,
): GeometryMode | undefined {
  const { geometry } = params
  if (
    geometry !== undefined &&
    (!geometry || typeof geometry !== 'object' || Array.isArray(geometry))
  ) {
    throw new Error('Invalid geometry settings')
  }
  const mode = setting(params, 'geometry_mode', 'geometry', 'mode')
  if (mode === 'eager' || mode === 'lazy' || mode === 'off') return mode
  if (mode !== undefined) throw new Error('Invalid geometry.mode setting')
  const snapshot = setting(params, 'geometry_snapshot', 'geometry', 'snapshot')
  if (snapshot === undefined) return undefined
  if (typeof snapshot !== 'boolean') throw new Error('Invalid geometry.snapshot setting')
  return snapshot ? 'eager' : 'off'
}

/** Read only explicit settings, whether from the wizard, ECC spec or TOML tables. */
export function workspaceFlowOverrides(parameters: Record<string, unknown> = {}) {
  const mode = normalizeGeometryMode(parameters)
  const replay = setting(parameters, 'replay_enabled', 'replay', 'enabled')
  const clockTree = setting(parameters, 'clock_tree', 'geometry', 'clock_tree')
  const corners = setting(
    parameters,
    'sta_max_parallel_corners',
    'sta',
    'max_parallel_corners',
  )
  return {
    ...(mode !== undefined ? { geometry_mode: mode } : {}),
    ...(typeof replay === 'boolean' ? { replay_enabled: replay } : {}),
    ...(typeof clockTree === 'boolean' ? { clock_tree: clockTree } : {}),
    ...(typeof corners === 'number' ? { sta_max_parallel_corners: corners } : {}),
  }
}
