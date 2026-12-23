import { expect, it } from 'vitest'
import type { MetricValue } from '@ecos-studio/shared'
import { staInsights } from './staInsights'

const aggregate = 'all_configured_corners'
function metric(id: string, value: number, corner?: string): MetricValue {
  return { id, name: id, stepId: 'STA', value, polarity: 'trend_only', corner }
}

function committed() {
  return [
    metric('sta_expected_corner_count', 13, aggregate),
    metric('sta_corner_count', 13, aggregate),
    metric('sta_missing_corner_count', 0, aggregate),
    metric('sta_coverage_unparseable_count', 0),
    metric('sta_setup_wns', 0, 'slow'),
    metric('sta_setup_tns', 0, 'typical'),
    metric('sta_setup_violation_count', 0, aggregate),
    metric('sta_hold_wns', 0.01, 'fast'),
    metric('sta_hold_tns', 0, 'typical'),
    metric('sta_hold_violation_count', 0, aggregate),
  ]
}

it('uses the separate worst corners and aggregate NVP without adding a fake corner', () => {
  const report = staInsights(committed(), null, [])
  expect(report?.corners.map((row) => row.corner)).toEqual(['slow', 'typical', 'fast'])
  expect(report).toMatchObject({
    allCornersMet: true,
    worstSetup: { corner: 'slow', wns: 0 },
    worstHold: { corner: 'fast', wns: 0.01 },
    setupViolationCount: 0,
    holdViolationCount: 0,
  })
})

it.each([
  ['sta_setup_violation_count', 1],
  ['sta_hold_violation_count', 1],
  ['sta_setup_tns', -0.001],
  ['sta_hold_tns', -0.001],
  ['sta_hold_wns', -0.001],
] as const)(
  'preserves a measured %s failure even at rounded setup WNS zero',
  (id, value) => {
    const rows = committed()
    rows.find((row) => row.id === id)!.value = value
    expect(staInsights(rows, null, [])?.allCornersMet).toBe(false)
  },
)

it('does not infer closure from incomplete or contradictory coverage', () => {
  expect(staInsights(committed(), null, ['missing'])?.allCornersMet).toBeNull()
  for (const rows of [
    [...committed(), metric('sta_coverage_available_count', 10)],
    committed().filter((m) => m.id !== 'sta_hold_tns'),
    committed().filter((m) => m.id !== 'sta_setup_violation_count'),
    committed().filter((m) => m.id !== 'sta_expected_corner_count'),
  ])
    expect(staInsights(rows, null, [])?.allCornersMet).toBeNull()
})

it('keeps omitted issue previews visible, without declaring closure', () => {
  expect(
    staInsights([], { issues: [], issueCount: 7, truncated: true }, []),
  ).toMatchObject({
    criticalPathIssueCount: 7,
    criticalPathsTruncated: true,
    allCornersMet: null,
  })
})

it('uses the indexed corner list without inventing per-corner slack', () => {
  const labels = [
    'slow',
    'typical',
    'fast',
    ...Array.from({ length: 10 }, (_, index) => 'index-' + index),
  ]
  const report = staInsights(committed(), null, [], labels)
  expect(report?.corners).toHaveLength(13)
  expect(report?.corners.at(-1)).toMatchObject({
    corner: 'index-9',
    setupWns: null,
    holdWns: null,
  })
  expect(report?.allCornersMet).toBe(true)
  expect(
    staInsights(committed(), null, [], [...labels, 'slow'])?.allCornersMet,
  ).toBeNull()
})

it('does not hide duplicate NVP failures or accept more labels than declared', () => {
  const duplicates = [metric('sta_setup_violation_count', 2, aggregate), ...committed()]
  expect(staInsights(duplicates, null, [])).toMatchObject({
    allCornersMet: false,
    setupViolationCount: null,
  })
  const contradictory = committed().map((row) => ({
    ...row,
    value: row.value === 13 ? 2 : row.value,
  }))
  expect(staInsights(contradictory, null, [])?.allCornersMet).toBeNull()
  expect(
    staInsights([...committed(), metric('sta_setup_wns', 0, 'slow')], null, [])
      ?.allCornersMet,
  ).toBeNull()
})

it('retains per-corner legacy totals and avoids double counting mixed projections', () => {
  const rows = ['slow', 'fast'].flatMap((corner) => [
    metric('sta_setup_wns', 0, corner),
    metric('sta_setup_tns', 0, corner),
    metric('sta_setup_violation_count', corner === 'slow' ? 1 : 0, corner),
    metric('sta_hold_wns', 0.02, corner),
    metric('sta_hold_tns', 0, corner),
    metric('sta_hold_violation_count', 0, corner),
  ])
  expect(staInsights(rows, null, [])?.setupViolationCount).toBe(1)
  const total = metric('sta_setup_violation_count', 1, aggregate)
  expect(staInsights([...rows, total], null, [])).toMatchObject({
    allCornersMet: false,
    setupViolationCount: 1,
  })
  total.value = 0
  expect(staInsights([...rows, total], null, [])).toMatchObject({
    allCornersMet: false,
    setupViolationCount: null,
  })
})

it('uses a negative path as counterevidence even when all scalar metrics round to zero', () => {
  const result = staInsights(
    committed(),
    {
      issueCount: 1,
      truncated: false,
      issues: [
        {
          issueId: 'near-zero',
          corner: 'slow',
          analysisType: 'setup',
          slackNs: -0.0004,
          startPoint: 'a',
          endPoint: 'b',
          pathGroup: 'clk',
          stages: [],
        },
      ],
    },
    [],
  )
  expect(result?.allCornersMet).toBe(false)
})
