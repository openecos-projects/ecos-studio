import { it, expect } from 'vitest'
import { scoutBadge, unplacedMacros } from './evidenceBadges'

it('requires successful, clocked STA and finite slack for calibration', () => {
  const scout = {
    status: 'succeeded',
    mode: 'full_sta',
    setupWnsNs: 0,
    estimatedFmaxMhz: null,
  } as const
  expect(scoutBadge(scout)).toBe('时序已校准')
  expect(scoutBadge(scout, true)).toBe('组合逻辑摸底')
  expect(scoutBadge({ ...scout, status: 'failed', setupWnsNs: null })).toBe('摸底失败')
  expect(scoutBadge({ ...scout, status: 'failed' })).toBe('摸底失败')
  expect(scoutBadge({ ...scout, setupWnsNs: NaN })).toBe('时序数据不足')
  expect(scoutBadge({ ...scout, setupWnsNs: null, estimatedFmaxMhz: 100 })).toBe(
    '已有主频估算',
  )
})
it('retains the worst unplaced macro count and distinguishes absent evidence', () => {
  expect(
    unplacedMacros([
      { id: 'unplaced_macros', value: 0 },
      { id: 'macro_placement_unplaced_macros', value: 2 },
    ]),
  ).toBe(2)
  expect(unplacedMacros([{ id: 'unplaced_std_cells', value: 1 }])).toBeUndefined()
  expect(unplacedMacros([{ id: 'unplaced_macros', value: 0 }])).toBe(0)
})
