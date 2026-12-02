import { expect, it } from 'vitest'
import { useFrontendSourceTabs } from './frontendSourceTabs'

it('activates existing tabs, guards dirty closes, and moves to a neighbor', () => {
  const state = useFrontendSourceTabs()
  const tabs = ['first', 'second', 'third'].map((path) => ({ path, label: path + '.sv' }))
  tabs.forEach(state.openOrActivate)
  state.openOrActivate(tabs[1]!)
  state.setDirty('second', true)
  expect(state.tabs.value).toEqual(tabs)
  expect(state.close('second')).toBe(false)
  expect(state.activeTab.value?.path).toBe('second')
  expect(state.close('second', true)).toBe(true)
  expect(state.isDirty('second')).toBe(false)
  expect(state.activeTab.value?.path).toBe('third')
  expect(state.close('third')).toBe(true)
  expect(state.activeTab.value?.path).toBe('first')
  expect(state.close('first')).toBe(true)
  expect(state.activeTab.value).toBeNull()
})
