import { createPinia, setActivePinia } from 'pinia'
import { expect, it } from 'vitest'
import { useCopilotStore } from '@/stores/copilotStore'
import { useAskCopilot } from './useAskCopilot'

it('opens an editable diagnostic draft and clears it on workspace switch', () => {
  setActivePinia(createPinia())
  const store = useCopilotStore()
  store.setWorkspace('/work/a')
  useAskCopilot().askCopilot({ prompt: 'Diagnose congestion', workspacePath: '/work/a' })
  expect(store.open).toBe(true)
  expect(store.draft).toBe('Diagnose congestion')
  expect(store.turns).toEqual([])
  store.setWorkspace('/work/b')
  useAskCopilot().askCopilot({ prompt: 'Stale diagnostic', workspacePath: '/work/a' })
  expect(store.draft).toBe('')
})
