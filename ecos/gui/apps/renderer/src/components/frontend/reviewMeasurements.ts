// CLI outcomes determine the verdict. Only matching step evidence can enrich it.
type Evidence = Record<string, unknown>
type Reading = { label: string; value: string; negative?: boolean }
type Part = Reading & { fraction: number }
export type TimingCorner = {
  library: string
  period: string
  paths: { kind: string; slack: string; negative: boolean; start: string; end: string }[]
}
interface Measurements {
  readings: Reading[]
  parts?: Part[]
  corners?: TimingCorner[]
  activity?: string
}

export function record(value: unknown): Evidence | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value))
    return value as Evidence
}

export function text(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function nonnegative(value: unknown): value is number {
  return finite(value) && value >= 0
}

function watts(value: number): string {
  if (value === 0) return '0 W'
  const [scale, unit]: [number, string] =
    value >= 1
      ? [1, 'W']
      : value >= 1e-3
        ? [1e3, 'mW']
        : value >= 1e-6
          ? [1e6, 'µW']
          : [1e9, 'nW']
  return Number((value * scale).toPrecision(4)) + ' ' + unit
}

function slack(value: number) {
  return (value > 0 ? '+' : '') + Number(value.toPrecision(4)) + ' ns'
}

function breakdown(
  total: number,
  pairs: [string, unknown][],
  format: (value: number) => string,
): Part[] | undefined {
  if (!total) return
  const parts: Part[] = []
  let sum = 0
  for (const [label, value] of pairs) {
    if (!nonnegative(value)) return
    sum += value
    parts.push({ label, value: format(value), fraction: value / total })
  }
  if (Math.abs(sum - total) <= total * 1e-6) return parts
}

function timing(detail: Evidence): Measurements | undefined {
  if (!Array.isArray(detail.corners) || !detail.corners.length) return
  const corners: TimingCorner[] = []
  let setup = Infinity
  let hold = Infinity
  for (const raw of detail.corners) {
    const corner = record(raw)
    if (!corner || (corner.status !== 'met' && corner.status !== 'violated')) return
    const paths: TimingCorner['paths'] = []
    for (const kind of ['setup', 'hold']) {
      const path = record(corner[kind])
      const value = path?.worst_slack_ns
      if (!finite(value)) return
      if (kind === 'setup') setup = Math.min(setup, value)
      else hold = Math.min(hold, value)
      paths.push({
        kind,
        slack: slack(value),
        negative: value < 0,
        start: text(path?.startpoint),
        end: text(path?.endpoint),
      })
    }
    corners.push({
      library: text(corner.liberty),
      period: finite(corner.period_ns) ? corner.period_ns + ' ns' : '',
      paths,
    })
  }
  if ((detail.status === 'violated') !== (setup < 0 || hold < 0)) return
  return {
    readings: [
      { label: 'Setup', value: slack(setup), negative: setup < 0 },
      { label: 'Hold', value: slack(hold), negative: hold < 0 },
    ],
    corners,
  }
}

export function reviewMeasurements(
  id: string,
  check: Evidence,
  report: Evidence | undefined,
): Measurements | undefined {
  const detail = report?.status === check.status ? report : undefined
  if (id === 'mapping' && check.status === 'complete' && nonnegative(check.area)) {
    const readings: Reading[] = [{ label: 'Area', value: check.area + ' Liberty units' }]
    if (nonnegative(check.cells))
      readings.push({ label: 'Cells', value: String(check.cells) })
    return {
      readings,
      parts:
        detail?.area === check.area && detail.cells === check.cells
          ? breakdown(
              check.area,
              [
                ['Combinational', detail.combinational_area],
                ['Sequential', detail.sequential_area],
              ],
              String,
            )
          : undefined,
    }
  }
  if (id === 'power' && check.status === 'estimated' && nonnegative(check.total_w)) {
    const readings = [{ label: 'Total', value: watts(check.total_w) }]
    if (detail?.total_w !== check.total_w) return { readings }
    const source = record(detail.activity)?.source
    const activity =
      source === 'vcd'
        ? 'VCD'
        : source === 'opensta_default'
          ? 'OpenSTA default'
          : undefined
    return {
      readings,
      activity,
      parts: breakdown(
        check.total_w,
        [
          ['Internal', detail.internal_w],
          ['Switching', detail.switching_w],
          ['Leakage', detail.leakage_w],
        ],
        watts,
      ),
    }
  }
  if (!detail) return
  if (id === 'timing' && (check.status === 'met' || check.status === 'violated'))
    return timing(detail)
  if (
    id === 'clockcross' &&
    (check.status === 'completed' || check.status === 'violations')
  ) {
    const stats = record(detail.stats)
    const readings: Reading[] = []
    if (nonnegative(check.unwaived_errors))
      readings.push({
        label: 'Unwaived errors',
        value: String(check.unwaived_errors),
        negative: check.unwaived_errors > 0,
      })
    if (nonnegative(stats?.crossings))
      readings.push({ label: 'CDC', value: String(stats.crossings) })
    if (nonnegative(stats?.reset_crossings))
      readings.push({ label: 'RDC', value: String(stats.reset_crossings) })
    if (readings.length > 1) return { readings }
  }
}
