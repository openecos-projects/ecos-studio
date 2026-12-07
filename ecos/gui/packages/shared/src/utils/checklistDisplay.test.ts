import { describe, expect, it } from 'vitest'
import { checklistDisplayState, isChecklistItemBlocked } from './checklistDisplay'

describe('checklistDisplayState', () => {
  it.each([
    [' PASS ', 'pass'],
    ['passed', 'pass'],
    ['Success', 'pass'],
    ['fail', 'warning'],
    ['failed', 'warning'],
    ['failure', 'warning'],
    [' ERROR ', 'warning'],
    ['warn', 'warning'],
    ['warning', 'warning'],
    ['attention', 'warning'],
    ['skip', 'skipped'],
    ['skipped', 'skipped'],
    ['ignore', 'skipped'],
    ['ignored', 'skipped'],
    ['unavailable', 'unavailable'],
    ['unknown', 'unavailable'],
    ['', 'unavailable'],
    [null, 'unavailable'],
    [undefined, 'unavailable'],
  ])('displays non-blocked %s as %s', (state, expected) => {
    expect(checklistDisplayState(state, false)).toBe(expected)
  })

  it.each(['failed', 'pass', 'ignored', 'unavailable', undefined])(
    'displays %s as failed when the blocked flag is set',
    (state) => {
      expect(checklistDisplayState(state, true)).toBe('failed')
    },
  )

  it('recognizes a blocked state independently of the flag', () => {
    const item = { state: ' BLOCKED ', blocked: false }
    expect(isChecklistItemBlocked(item)).toBe(true)
    expect(checklistDisplayState(item.state, item.blocked)).toBe('failed')
    expect(isChecklistItemBlocked({ state: 'failed', blocked: false })).toBe(false)
  })
})
