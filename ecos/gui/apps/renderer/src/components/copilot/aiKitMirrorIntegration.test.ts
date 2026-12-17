// @vitest-environment happy-dom

import { mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { assert, expect, it, vi } from 'vitest'
import {
  AI_CONTRACT_VERSION,
  classifyToolProposalPolicy,
  mapAutoClosureWorkspacePrefix,
  normalizeAiEvent,
  resolveAgentPriors,
  type AiActionSuggestion,
  type AiHostAdapter,
  type LayoutTarget,
} from '@ecos/ai-core'
import { AiActionChips, AiProposalGuardBanner, provideAiHost } from '@ecos/ai-ui'
import tokens from '@ecos/ai-ui/styles/tokens.css?inline'

const meta = {
  scope: { projectId: 'demo', workspaceId: 'ws', contextGeneration: 1 },
  runId: 'run-1',
  seq: 1,
  timestamp: '2026-01-01T00:00:00Z',
}

function createHost() {
  const actions = {
    focusLayout: vi.fn<(target: LayoutTarget) => void>(),
    dispatch(action: AiActionSuggestion) {
      if (action.kind === 'jump_layout' && action.layoutTarget) {
        actions.focusLayout(action.layoutTarget)
      }
    },
  }
  return {
    capabilities: {
      supportsNativeViewer: true,
      supportsLocalFiles: true,
      supportsLocalCli: true,
      supportsLocalModelDiscovery: true,
      supportsManagedQuota: false,
      supportsHeadlessRunner: false,
    },
    context: { current: () => meta.scope, subscribe: vi.fn() },
    chat: { send: vi.fn(), abort: vi.fn() },
    proposals: { confirm: vi.fn(), dismiss: vi.fn() },
    autopilot: { start: vi.fn(), cancel: vi.fn() },
    tuning: { start: vi.fn(), cancel: vi.fn() },
    rtlStudio: { read: vi.fn(), fastcheck: vi.fn() },
    diagnosis: { inspect: vi.fn() },
    providers: { list: vi.fn(), verify: vi.fn() },
    actions,
  } satisfies AiHostAdapter
}

it('dispatches a normalized layout chip to the injected Studio host beside the guard banner', async () => {
  const host = createHost()
  const { payload } = normalizeAiEvent(
    {
      event: 'action_suggestions',
      data: {
        actions: [
          {
            id: 'point',
            kind: 'jump_layout',
            label: 'Locate',
            description: 'Focus layout',
            stepId: 'route',
            xUm: 0,
            yUm: 12.5,
          },
        ],
      },
    },
    meta,
  )
  assert(payload.type === 'action_suggestions')
  const wrapper = mount(
    defineComponent({
      setup() {
        provideAiHost(host)
        return () => [
          h(AiProposalGuardBanner, { tone: 'warn', mode: 'expert' }),
          h(AiActionChips, { actions: payload.actions, autoDispatch: true }),
        ]
      },
    }),
  )
  expect(wrapper.get('[role="status"]').attributes('data-tone')).toBe('warn')
  expect(tokens).toContain('--ecos-ai-accent')
  await wrapper.get('button').trigger('click')
  expect(host.actions.focusLayout).toHaveBeenCalledExactlyOnceWith({
    kind: 'point',
    stepId: 'route',
    xUm: 0,
    yUm: 12.5,
  })
  wrapper.unmount()
})

it('normalizes Web SSE and Studio IPC tool results to the same versioned event', () => {
  const result = { sessionId: 'tune-1', status: 'running' }
  const web = normalizeAiEvent(
    {
      event: 'tool_result',
      data: { callId: 'call-1', ok: true, durationMs: 9, result },
    },
    meta,
  )
  const studio = normalizeAiEvent(
    {
      type: 'tool.result',
      runId: meta.runId,
      id: 'call-1',
      ok: true,
      durationMs: 9,
      result: { structuredContent: result },
    },
    meta,
  )
  expect(studio).toStrictEqual(web)
  expect(web.schemaVersion).toBe(AI_CONTRACT_VERSION)
})

it('uses candidate workspace names and requires budget confirmation before tuning', () => {
  const policy = classifyToolProposalPolicy('ecc_tune_session', { action: 'start' })
  expect(policy).toMatchObject({
    requiresProposal: true,
    guard: 'budget_confirm',
    minPolicy: 'candidate',
  })
  expect(mapAutoClosureWorkspacePrefix('closure_9t', policy.minPolicy)).toBe(
    'cand_closure_9t',
  )
  expect(resolveAgentPriors(null)).toMatchObject({ active: false, matchLevel: 'default' })
})
