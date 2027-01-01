const WORKSPACE_PARAMETER_IDS = new Set([
  'geometry.clock_tree',
  'db.thread_number',
  'db.spef_path',
  'db.vcd_path',
])

export function isHiddenStepParameter(
  parameterId: unknown,
  hasGeometryMode: boolean,
): boolean {
  return (
    (parameterId === 'geometry.snapshot' && hasGeometryMode) ||
    (typeof parameterId === 'string' && WORKSPACE_PARAMETER_IDS.has(parameterId))
  )
}
