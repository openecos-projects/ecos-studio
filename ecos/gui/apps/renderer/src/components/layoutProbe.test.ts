import { expect, it } from 'vitest'
import { checklistProbe } from './layoutProbe'

it('routes CTS and STA findings to their respective native analysis tabs', () => {
  expect(checklistProbe('CTS')).toEqual({ kind: 'clock_tree' })
  expect(checklistProbe('STA')).toEqual({ kind: 'timing_path', id: '0' })
})
