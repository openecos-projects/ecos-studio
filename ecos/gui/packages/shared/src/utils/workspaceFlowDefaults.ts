/** Studio defaults for new backend workspaces. */
export const WORKSPACE_FLOW_DEFAULTS = {
  replay_enabled: true,
  clock_tree: true,
  sta_max_parallel_corners: 5,
} as const

/** Read only explicit settings, whether from the wizard, ECC spec or TOML tables. */
export function workspaceFlowOverrides(parameters: Record<string, unknown> = {}) {
  function value(displayKey: string, group: string, name: string) {
    const section = parameters[group]
    return (
      parameters[displayKey] ??
      parameters[`${group}.${name}`] ??
      (section && typeof section === 'object'
        ? (section as Record<string, unknown>)[name]
        : undefined)
    )
  }

  const replay = value('replay_enabled', 'replay', 'enabled')
  const clockTree = value('clock_tree', 'geometry', 'clock_tree')
  const corners = value('sta_max_parallel_corners', 'sta', 'max_parallel_corners')
  return {
    ...(typeof replay === 'boolean' ? { replay_enabled: replay } : {}),
    ...(typeof clockTree === 'boolean' ? { clock_tree: clockTree } : {}),
    ...(typeof corners === 'number' ? { sta_max_parallel_corners: corners } : {}),
  }
}
