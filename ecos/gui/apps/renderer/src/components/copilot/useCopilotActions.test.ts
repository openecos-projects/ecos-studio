// @vitest-environment happy-dom
import { defineComponent } from 'vue'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { routerKey } from 'vue-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { useCopilotActions } from './useCopilotActions'

enableAutoUnmount(afterEach)

function mountActions(
  options: {
    workspacePath?: string
    routeQuery?: Record<string, string>
    flowSteps?: Array<{ stepId: string }>
  } = {},
) {
  const workspacePath = options.workspacePath ?? '/work/demo'
  const pinia = createPinia()
  const session = useBackendWorkspaceSession(pinia)
  if (options.flowSteps) {
    session.workspacePath = workspacePath
    session.projection = {
      status: 'ready',
      data: {
        flow: {
          status: 'ready',
          data: { steps: options.flowSteps },
          issues: [],
        },
      },
    } as typeof session.projection
  }
  const push = vi.fn()
  let actions!: ReturnType<typeof useCopilotActions>
  const Harness = defineComponent({
    setup() {
      actions = useCopilotActions(() => workspacePath)
      return () => null
    },
  })
  mount(Harness, {
    global: {
      plugins: [pinia],
      provide: {
        [routerKey as symbol]: {
          push,
          currentRoute: {
            value: {
              path: '/workspace/home',
              query: options.routeQuery ?? {},
            },
          },
        },
      },
    },
  })
  return { actions, push }
}

describe('useCopilotActions', () => {
  it('routes jump_step actions to Workbench v2 flow tab with preserved workspace query params', async () => {
    const { actions, push } = mountActions({
      routeQuery: {
        projectRoot: '/work',
        workspaceId: 'demo',
        tab: 'analysis',
        analysisTab: 'timing',
      },
    })

    await actions.dispatch({
      id: 'step',
      kind: 'jump_step',
      stepId: 'place',
      label: '查看步骤 place',
    })

    expect(push).toHaveBeenCalledExactlyOnceWith({
      path: '/workspace/home',
      query: {
        projectRoot: '/work',
        workspaceId: 'demo',
        tab: 'flow',
        step: 'place',
      },
    })
  })

  it('canonicalizes jump_step stepId against the active workspace flow projection', async () => {
    const { actions, push } = mountActions({
      flowSteps: [{ stepId: 'preFloorplan' }, { stepId: 'macroPlacement' }],
    })

    await actions.dispatch({
      id: 'cause',
      kind: 'jump_step',
      stepId: 'macro_placement',
      label: '查看上游步骤',
    })

    expect(push).toHaveBeenCalledExactlyOnceWith({
      path: '/workspace/home',
      query: {
        tab: 'flow',
        step: 'macroPlacement',
      },
    })
  })

  it('routes log jump_step actions to the Workbench v2 logs tab', async () => {
    const { actions, push } = mountActions()

    await actions.openLog('route')

    expect(push).toHaveBeenCalledExactlyOnceWith({
      path: '/workspace/home',
      query: {
        tab: 'logs',
        step: 'route',
      },
    })
  })
})
