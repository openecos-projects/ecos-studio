// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import BeginnerWorkspaceGuide from './BeginnerWorkspaceGuide.vue'
const setExperienceMode = vi.hoisted(() => vi.fn())
vi.mock('@/stores/copilotStore', () => ({
  useCopilotStore: () => ({ status: {}, setExperienceMode }),
}))
it('follows live flow transitions and switches experience independently of execution', async () => {
  const guide = mount(BeginnerWorkspaceGuide, {
    props: { state: 'ready_to_run', layout: false, busy: false },
  })
  await guide.get('.wb-primary').trigger('click')
  expect(guide.emitted('run')).toHaveLength(1)
  await guide.setProps({ state: 'failed' })
  await guide.get('.wb-primary').trigger('click')
  expect(guide.emitted('inspect')).toHaveLength(1)
  await guide.setProps({ state: 'finished', layout: true })
  await guide.get('.wb-primary').trigger('click')
  expect(guide.emitted('viewer')).toHaveLength(1)
  await guide.get('.wb-primary').trigger('click')
  expect(guide.emitted('signoff')).toHaveLength(1)
  await guide.setProps({ state: 'running', busy: true })
  await guide.get('button:last-child').trigger('click')
  expect(setExperienceMode).toHaveBeenCalledExactlyOnceWith('expert')
  guide.unmount()
})
