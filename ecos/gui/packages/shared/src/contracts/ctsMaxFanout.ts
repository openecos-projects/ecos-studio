export const CTS_MAX_FANOUT_RANGE = [1, 200] as const

export const CTS_MAX_FANOUT_ERROR = `Max Fanout must be an integer from ${CTS_MAX_FANOUT_RANGE[0]} to ${CTS_MAX_FANOUT_RANGE[1]}.`

export function isCtsMaxFanout(value: unknown): value is number {
  const [minimum, maximum] = CTS_MAX_FANOUT_RANGE
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= minimum &&
    value <= maximum
  )
}

export function assertWorkspaceCreateMaxFanout(parameters: unknown): void {
  if (typeof parameters !== 'object' || parameters === null) return
  const value = (parameters as Record<string, unknown>)['cts.max_fanout']
  if (value !== undefined && !isCtsMaxFanout(value)) {
    throw new Error(CTS_MAX_FANOUT_ERROR)
  }
}
