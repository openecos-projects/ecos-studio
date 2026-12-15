const WORKSPACE_PARAMETER_IDS = new Set([
  'geometry.clock_tree',
  'db.thread_number',
  'db.spef_path',
  'db.vcd_path',
])

export function hasDedicatedWorkspaceEditor(parameterId: unknown): boolean {
  return typeof parameterId === 'string' && WORKSPACE_PARAMETER_IDS.has(parameterId)
}
