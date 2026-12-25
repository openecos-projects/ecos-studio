export const SIM_SUITE_IDS = ['cpu_tests', 'coremark'] as const

export type SimSuite = (typeof SIM_SUITE_IDS)[number]

export interface SimRunContext {
  suite: SimSuite
  mode: 'all' | 'selected'
  cases: string[]
}

export function simContextsEqual(left: SimRunContext, right: SimRunContext): boolean {
  return (
    left.suite === right.suite &&
    left.mode === right.mode &&
    normalizedCaseKey(left.cases) === normalizedCaseKey(right.cases)
  )
}

export function normalizeSimCaseNameForComparison(value: string): string {
  const filename = value.trim().replace(/\\/g, '/').split('/').pop() ?? ''
  if (filename.endsWith('.soc.bin')) {
    return filename.slice(0, -'.soc.bin'.length)
  }
  if (filename.endsWith('.soc')) {
    return filename.slice(0, -'.soc'.length)
  }
  return filename
}

function normalizedCaseKey(items: string[]): string {
  return [
    ...new Set(
      items.map((item) => normalizeSimCaseNameForComparison(item)).filter(Boolean),
    ),
  ]
    .sort()
    .join('\n')
}

// Only catalog names can be sent to a new run. Result names may include .soc or .soc.bin.
export function restoreSimSelection(
  result: SimRunContext | null,
  available: string[],
  defaults: string[],
): SimRunContext {
  if (result?.suite === 'coremark' || result?.mode === 'all') return result
  const catalog = new Map(
    available.map((name) => [normalizeSimCaseNameForComparison(name), name]),
  )
  const selected = result?.cases.map((name) =>
    catalog.get(normalizeSimCaseNameForComparison(name)),
  )
  const cases =
    selected?.length && selected.every((name): name is string => !!name)
      ? [...new Set(selected)]
      : defaults.length
        ? defaults
        : available.slice(0, 1)
  return { suite: 'cpu_tests', mode: 'selected', cases }
}

export function filterSimResults<T extends { name: string; ok: boolean }>(
  results: T[],
  query: string,
  status: 'all' | 'failed' | 'passed',
  failuresFirst: boolean,
) {
  const term = query.trim().toLowerCase()
  const rows = results.filter(
    (row) =>
      (status === 'all' || row.ok === (status === 'passed')) &&
      row.name.toLowerCase().includes(term),
  )
  return failuresFirst ? rows.sort((a, b) => Number(a.ok) - Number(b.ok)) : rows
}
