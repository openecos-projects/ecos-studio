// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, expect, it, vi } from 'vitest'
import {
  validateMacroPlacementsProposal,
  type CopilotRtlDiffProposal,
} from '@ecos-studio/shared'
import CopilotRtlDiffCard from './CopilotRtlDiffCard.vue'
import CopilotMacroPreviewCard from './CopilotMacroPreviewCard.vue'
import { useCopilotStore } from '@/stores/copilotStore'
const { api } = vi.hoisted(() => ({
  api: {
    copilot: { applyRtlProposal: vi.fn() },
    chipViewer: { visualFocusTarget: vi.fn(), isOpen: vi.fn() },
  },
}))
vi.mock('@/platform/desktop', () => ({ getOptionalDesktopApi: () => api }))
beforeEach(() => {
  setActivePinia(createPinia())
})
it('shows numbered changes and requests regeneration after a stale hash', async () => {
  const proposal: CopilotRtlDiffProposal = {
    id: 'p',
    path: 'a.sv',
    summary: '',
    projectRoot: '/p',
    baseSha256: 'ab'.repeat(32),
    nextSha256: 'bc'.repeat(32),
    addedLines: 1,
    removedLines: 1,
    unifiedDiff: '@@ -1 +1 @@\n-old\n+new\n',
    proposedContent: 'new',
    status: 'pending',
    fastcheck: {
      available: false,
      fallbackUsed: true,
      passed: false,
      engines: [],
      diagnostics: [],
    },
  }
  const wrapper = mount(CopilotRtlDiffCard, { props: { proposal } })
  expect(wrapper.get('.added').text()).toContain('+new')
  expect(wrapper.get('summary').text()).toContain('fallback')
  const store = useCopilotStore()
  const apply = vi.spyOn(store, 'applyRtlProposal')
  await wrapper.findAll('button')[1]!.trigger('click')
  expect(apply).toHaveBeenCalledWith(proposal)
  await wrapper.setProps({
    proposal: { ...proposal, status: 'conflict', conflictMessage: 'Source changed' },
  })
  expect(wrapper.get('[role=alert]').text()).toContain('Source changed')
  expect(wrapper.findAll('button')[1]!.element.disabled).toBe(true)
  const send = vi.spyOn(store, 'sendMessage').mockResolvedValue()
  await wrapper.findAll('button')[2]!.trigger('click')
  expect(send).toHaveBeenCalledWith(expect.stringContaining('a.sv'))
})
it('highlights a collision, disables apply and focuses the proposed DBU bounds', async () => {
  const a = { instance: 'u1', x: 2, y: 1, width: 4, height: 2, orientation: 'R0' }
  const geometry = {
    dieArea: { lx: 0, ly: 0, hx: 10, hy: 10 },
    coreArea: null,
    beforePlacements: [{ ...a, x: 0 }],
    placements: [a, { ...a, instance: 'u2' }],
  }
  const wrapper = mount(CopilotMacroPreviewCard, {
    props: {
      context: {
        projectRoot: '/p',
        projectId: 'p',
        workspacePath: '/p/w',
        workspaceId: 'w',
      },
      proposal: {
        ...geometry,
        id: 'm',
        summary: 'set',
        expectedRevision: 4,
        workspaceId: 'w',
        status: 'pending',
        dbuPerMicron: 1000,
        tclContent: '',
        validation: validateMacroPlacementsProposal(geometry),
      },
    },
  })
  expect(wrapper.findAll('rect.invalid')).toHaveLength(2)
  expect(wrapper.find('line').exists()).toBe(true)
  const buttons = wrapper.findAll('button')
  expect(buttons[buttons.length - 1]!.element.disabled).toBe(true)
  api.chipViewer.isOpen.mockResolvedValue({ open: true })
  api.chipViewer.visualFocusTarget.mockResolvedValue({ focused: true })
  await buttons[buttons.length - 2]!.trigger('click')
  await flushPromises()
  expect(api.chipViewer.visualFocusTarget).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'bbox', target: '2000,1000,6000,3000' }),
  )
})
