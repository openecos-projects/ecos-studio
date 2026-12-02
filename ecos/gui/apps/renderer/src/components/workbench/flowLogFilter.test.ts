import { describe, expect, it } from 'vitest'
import { filterFlowLog, type FlowLogFilter } from './flowLogFilter'

const options: FlowLogFilter = {
  severity: 'all',
  query: '',
  regex: false,
  collapseDividers: true,
}
const log =
  '========\r\n[INFO] 0 errors\r\n[WARN] density high\r\n\x1b[31mERROR: invalid clock\x1b[0m\r\nERROR: no route\r\n********\r\n'

describe('flow log filtering', () => {
  it('counts source lines and maps visible lines after removing ANSI and dividers', () => {
    expect(filterFlowLog(log, options)).toMatchObject({
      stats: {
        total: 6,
        errorCount: 2,
        warningCount: 1,
        firstErrorLine: 4,
        firstWarningLine: 3,
      },
      lineNumbers: [2, 3, 4, 5],
      text: '[INFO] 0 errors\n[WARN] density high\nERROR: invalid clock\nERROR: no route',
    })
    expect(filterFlowLog('', options).stats.total).toBe(0)
  })

  it('combines exact severity filters with case-insensitive search', () => {
    expect(filterFlowLog(log, { ...options, severity: 'warnings' }).lineNumbers).toEqual([
      3,
    ])
    expect(
      filterFlowLog(log, { ...options, severity: 'errors', query: 'CLOCK' }).lineNumbers,
    ).toEqual([4])
    expect(
      filterFlowLog(log, { ...options, regex: true, query: '^(ERROR|\\[WARN\\])' })
        .lineNumbers,
    ).toEqual([3, 4, 5])
    expect(
      filterFlowLog(log, { ...options, collapseDividers: false }).lineNumbers,
    ).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('reports invalid regex and keeps the selected severity visible', () => {
    expect(
      filterFlowLog(log, { ...options, severity: 'errors', regex: true, query: '[' }),
    ).toMatchObject({
      invalidRegex: true,
      lineNumbers: [4, 5],
    })
  })
})

it('filters a pathological regex within the renderer time budget', () => {
  const content = `${'a'.repeat(40)}!\nAAAA\n`
  const started = performance.now()
  const filtered = filterFlowLog(content, { ...options, query: '(a+)+$', regex: true })
  expect(performance.now() - started).toBeLessThan(20)
  expect(filtered).toMatchObject({ text: 'AAAA', lineNumbers: [2], invalidRegex: false })
  expect(
    filterFlowLog(content, { ...options, query: '(?=a)', regex: true }),
  ).toMatchObject({
    invalidRegex: true,
    regexError: 'unsupported',
    lineNumbers: [1, 2],
  })
})
