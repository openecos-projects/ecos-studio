// @vitest-environment happy-dom
import { useI18n } from '@/i18n'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { routerKey } from 'vue-router'
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import type { CopilotStatus, PpaSummary } from '@ecos-studio/shared'
import { useCopilotStore } from '@/stores/copilotStore'
import CopilotPpaEstimateCard from './CopilotPpaEstimateCard.vue'

beforeEach(() => useI18n().setLocale('zh-CN'))
afterEach(() => useI18n().setLocale('en'))

enableAutoUnmount(afterEach)

const estimate: PpaSummary = {
  snapshotId: 'snap-1',
  profile: 'fast-timing-v1',
  status: 'complete',
  target: 200,
  projection: false,
  verifiedSignoffFmaxMhz: null,
  wns: -0.5,
  tns: -2.0,
  fmax: 180,
  mapped: 1200,
  die: 2500,
  coreUtil: 0.55,
  path: {
    startpoint: 'u_alu/a',
    endpoint: 'u_alu/q',
    levels: 14,
    hint: 'logic_depth',
  },
  levels: 14,
  expected: 165,
  low: 140,
  high: 190,
  scope: undefined,
  hints: [],
}

describe('CopilotPpaEstimateCard', () => {
  it('passes active workspace and project query context when navigating to /area-estimate from workspace', async () => {
    const pinia = createPinia()
    const store = useCopilotStore(pinia)
    store.status = {
      activeContext: {
        projectRoot: '/projects/alu',
        projectId: 'alu',
        workspacePath: '/projects/alu/ws_0001',
        workspaceId: 'ws_0001',
      },
    } as CopilotStatus
    const push = vi.fn()
    const wrapper = mount(CopilotPpaEstimateCard, {
      props: { estimate },
      global: {
        plugins: [pinia],
        provide: {
          [routerKey as symbol]: {
            push,
            currentRoute: {
              value: {
                path: '/workspace/home',
                query: {
                  projectRoot: '/projects/alu',
                  projectName: 'ALU',
                  workspaceId: 'ws_0001',
                },
              },
            },
          },
        },
      },
    })

    await wrapper
      .findAll('button')
      .find((button) => button.text() === '完整评估')!
      .trigger('click')

    expect(push).toHaveBeenCalledExactlyOnceWith({
      path: '/area-estimate',
      query: {
        projectRoot: '/projects/alu',
        projectName: 'ALU',
        workspacePath: '/projects/alu/ws_0001',
        workspaceId: 'ws_0001',
      },
    })
  })

  it('preserves Project Hub return context when opened from /projects and avoids cross-project leakage', async () => {
    const pinia = createPinia()
    const store = useCopilotStore(pinia)
    store.status = {
      activeContext: {
        projectRoot: '/projects/alu',
        projectId: 'alu',
        workspacePath: '/projects/alu/ws_0001',
        workspaceId: 'ws_0001',
      },
    } as CopilotStatus
    const push = vi.fn()
    const wrapper = mount(CopilotPpaEstimateCard, {
      props: { estimate },
      global: {
        plugins: [pinia],
        provide: {
          [routerKey as symbol]: {
            push,
            currentRoute: {
              value: {
                path: '/projects',
                query: {
                  projectRoot: '/projects/other',
                  projectName: 'Other',
                },
              },
            },
          },
        },
      },
    })

    await wrapper
      .findAll('button')
      .find((button) => button.text() === '完整评估')!
      .trigger('click')

    expect(push).toHaveBeenCalledExactlyOnceWith({
      path: '/area-estimate',
      query: {
        from: 'projects',
        projectRoot: '/projects/alu',
        workspacePath: '/projects/alu/ws_0001',
        workspaceId: 'ws_0001',
      },
    })
  })

  it('does not leak unrelated route projectRoot for a standalone workspace', async () => {
    const pinia = createPinia()
    const store = useCopilotStore(pinia)
    store.status = {
      activeContext: {
        projectRoot: null,
        projectId: null,
        workspacePath: '/standalone/ws',
        workspaceId: 'ws',
      },
    } as CopilotStatus
    const push = vi.fn()
    const wrapper = mount(CopilotPpaEstimateCard, {
      props: { estimate },
      global: {
        plugins: [pinia],
        provide: {
          [routerKey as symbol]: {
            push,
            currentRoute: {
              value: {
                path: '/projects',
                query: {
                  projectRoot: '/projects/other',
                  projectName: 'Other',
                },
              },
            },
          },
        },
      },
    })

    await wrapper
      .findAll('button')
      .find((button) => button.text() === '完整评估')!
      .trigger('click')

    expect(push).toHaveBeenCalledExactlyOnceWith({
      path: '/area-estimate',
      query: {
        workspacePath: '/standalone/ws',
        workspaceId: 'ws',
      },
    })
  })
})
