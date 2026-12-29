// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { effectScope, ref } from 'vue'
import { expect, it, vi } from 'vitest'
import type { WorkspaceCheckResult } from '@ecos-studio/shared'
import WorkspaceReadinessCard from './WorkspaceReadinessCard.vue'
import { useWorkspaceReadiness } from './useWorkspaceReadiness'
import type { FailureDiagnosis } from './failureDiagnosis'
const { check } = vi.hoisted(() => ({ check: vi.fn() }))
vi.mock('@/platform/desktop', () => ({
  getOptionalDesktopApi: () => ({ diagnostics: { checkWorkspaceReadiness: check } }),
}))
const blocked: WorkspaceCheckResult = {
  availability: 'checked',
  status: 'blocked',
  checks: [
    {
      id: 'pdk',
      category: 'pdk',
      status: 'blocker',
      step: 'filler',
      summary: 'Missing GDS layer map',
    },
  ],
  earliestBlockedStep: 'filler',
  diagnostics: [],
}
it('renders the blocker, navigation and asynchronous checks, hiding healthy and duplicate results', async () => {
  const wrapper = mount(WorkspaceReadinessCard, { props: { result: blocked } })
  expect(wrapper.text()).toContain('Missing GDS layer map')
  const [action, fast, deep] = wrapper.findAll('button')
  await action!.trigger('click')
  expect(wrapper.emitted('jump')?.[0]?.[0]).toMatchObject({
    action: { id: 'resource_manager' },
  })
  await deep!.trigger('click')
  await fast!.trigger('click')
  expect(wrapper.emitted('check')).toEqual([['deep'], ['fast']])
  await wrapper.setProps({ busy: 'deep' })
  expect(wrapper.find('.pi-spinner').exists()).toBe(true)
  await wrapper.setProps({
    diagnosis: { code: 'pdk', causeStep: 'filler' } as FailureDiagnosis,
  })
  expect(wrapper.text()).toBe('')
  await wrapper.setProps({
    diagnosis: undefined,
    result: { ...blocked, status: 'ready' },
  })
  expect(wrapper.text()).toBe('')
})
it('debounces workspace changes and discards an older blocked response', async () => {
  vi.useFakeTimers()
  const scope = effectScope(),
    path = ref('/p/a')
  let finish!: (result: WorkspaceCheckResult) => void
  const ready = { ...blocked, status: 'ready' }
  check
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    .mockResolvedValue(ready)
  try {
    const state = scope.run(() =>
      useWorkspaceReadiness(
        () => ({ workspacePath: path.value, projectPath: '/p' }),
        () => '',
      ),
    )!
    await vi.advanceTimersByTimeAsync(250)
    path.value = '/p/b'
    path.value = '/p/c'
    await vi.advanceTimersByTimeAsync(250)
    finish(blocked)
    await flushPromises()
    expect(state.result.value).toEqual(ready)
    expect(check).toHaveBeenCalledTimes(2)
  } finally {
    scope.stop()
    vi.useRealTimers()
  }
})
it('opens the producer repair with the diagnosed step and preserves fork parameters', async () => {
  const item = {
    ...blocked.checks[0]!,
    id: 'step.upstream_artifact_missing',
    step: 'placement',
  }
  const action = {
    id: 'rerun_producer',
    label_fallback: 'Rerun',
    label_key: 'rerun',
    tier: 'auto' as const,
    rerun_from_step: 'cts',
  }
  const diagnostic = {
    schema_version: 1 as const,
    id: 'id',
    scope: 'step' as const,
    severity: 'blocker' as const,
    confidence: 'confirmed' as const,
    kind: 'input',
    code: item.id,
    summary: item.summary,
    fingerprint: 'fp',
    actions: [
      action,
      {
        ...action,
        id: 'fork_candidate',
        prefer_fork: true,
        params: { from_step: 'cts' },
      },
    ],
  }
  const wrapper = mount(WorkspaceReadinessCard, {
    props: { result: { ...blocked, checks: [item], diagnostics: [diagnostic] } },
  })
  const buttons = wrapper.findAll('button')
  expect(buttons[0]!.text()).toBe('Rerun cts')
  await buttons[0]!.trigger('click')
  await buttons[1]!.trigger('click')
  expect(wrapper.emitted('jump')?.map(([jump]) => jump)).toMatchObject([
    { action: { id: 'rerun_step', params: { step: 'cts' } } },
    { action: { id: 'fork_candidate', prefer_fork: true, params: { from_step: 'cts' } } },
  ])
  wrapper.unmount()
})

it('identifies missing macro masters in readiness warnings', () => {
  const code = 'missing_macro_gds'
  const w = mount(WorkspaceReadinessCard, {
    props: {
      result: {
        ...blocked,
        checks: [{ ...blocked.checks[0], id: code, summary: 'Check libraries' }],
        diagnostics: [
          {
            schema_version: 1,
            id: code,
            code,
            kind: 'pdk',
            confidence: 'confirmed',
            scope: 'step',
            severity: 'warning',
            summary: 'Check libraries',
            fingerprint: 'pdk',
            facts: { masters: ['SRAM_X'] },
          },
        ],
      },
    },
  })
  expect(w.text()).toContain('Not foundry tapeout GDS')
  expect(w.text()).toContain('SRAM_X')
})
