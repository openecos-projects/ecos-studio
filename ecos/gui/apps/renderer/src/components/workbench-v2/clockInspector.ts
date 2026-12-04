export function reciprocalClockValue(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return null
  const converted = 1000 / value
  return Number.isFinite(converted) ? converted : null
}

export function clockConstraintCandidates(configuredFile?: string): string[] {
  return [
    ...new Set(
      [configuredFile?.trim(), 'design.sdc', 'timing_constraints_template.tcl'].filter(
        (path): path is string => Boolean(path),
      ),
    ),
  ]
}

export function inspectClockConstraint(
  candidates: readonly { file: string; content: string | null }[],
) {
  const constraint = candidates.find(({ content }) => content !== null)
  if (!constraint) return null
  const content = constraint.content ?? ''
  const primaryClocks = content.match(
    /^[ \t]*primary_clocks[ \t]*=[ \t]*("""|''')([\s\S]*?)\1/m,
  )
  const commands = (primaryClocks?.[2] ?? content).replace(/\\\r?\n/g, ' ')
  const firstClock = commands.match(/^[ \t]*create_clock\b[^\r\n]*/m)?.[0]
  const period = Number(firstClock?.match(/\s-period\s+\{?([\d.eE+-]+)\}?(?=\s|$)/)?.[1])
  return {
    file: constraint.file,
    periodNs: reciprocalClockValue(period) === null ? null : period,
  }
}
