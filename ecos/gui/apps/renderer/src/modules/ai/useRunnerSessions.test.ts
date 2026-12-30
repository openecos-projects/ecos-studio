// @vitest-environment happy-dom
import { defineComponent, ref } from 'vue'
import { createPinia } from 'pinia'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import type { AutopilotSessionSnapshot } from '@ecos-studio/shared'
import { base, bridge, projectRoot } from './runnerTestKit'
import { useRunnerSessions } from './useRunnerSessions'

afterEach(() => {
  delete window.ecosDesktop
  vi.clearAllMocks()
})
enableAutoUnmount(afterEach)

const session = {
  ...base,
  id: 'ap-1',
  sessionId: 'ap-1',
  projectRoot,
  workspaceId: 'main',
  currentStage: 'first_pass',
  status: 'running_first_pass',
  goalMode: 'safe_pass',
  timeline: [],
} as unknown as AutopilotSessionSnapshot

it('normalizes projectRoot paths across refresh, events and perform without dropping sessions', async () => {
  const { api } = bridge([
    session,
    { ...session, id: 'other', sessionId: 'other', projectRoot: '/work/gcd-other' },
  ])
  const rootRef = ref<string | undefined>(projectRoot + '/')
  const requestedRef = ref<string | undefined>(undefined)
  let exposed!: ReturnType<typeof useRunnerSessions<AutopilotSessionSnapshot>>

  const Host = defineComponent({
    setup() {
      exposed = useRunnerSessions(
        () => rootRef.value,
        (s): s is AutopilotSessionSnapshot => 'goalMode' in s,
        (s) => s.status === 'running_first_pass',
        () => requestedRef.value,
      )
      return () => null
    },
  })

  mount(Host, { global: { plugins: [createPinia()] } })
  await flushPromises()

  expect(exposed.sessions.value.map((s) => s.sessionId)).toEqual(['ap-1'])
  expect(exposed.selected.value?.sessionId).toBe('ap-1')
  expect(api.subscribe).toHaveBeenCalledOnce()

  const before = exposed.sessions.value
  await exposed.perform(async () => ({ ...session }))
  expect(exposed.sessions.value).toBe(before)
  await exposed.perform(async () => ({ ...session, repairRound: 2 }))
  expect(exposed.selected.value?.repairRound).toBe(2)

  const updated = {
    ...session,
    status: 'succeeded',
    updatedAt: '2026-01-01T02:00:00Z',
  } as unknown as AutopilotSessionSnapshot
  api.getAutopilot.mockResolvedValue(updated)

  const onEvent = api.onEvent.mock.calls[0][0]
  onEvent({ projectRoot: '/work/gcd-other', sessionId: 'ap-1', seq: 2 })
  onEvent({ projectRoot: projectRoot + '//', sessionId: 'ap-1', seq: 1 })

  await vi.waitFor(() => expect(api.getAutopilot).toHaveBeenCalledOnce())
  await flushPromises()
  expect(exposed.selected.value?.status).toBe('succeeded')

  const last = exposed.sessions.value
  await exposed.perform(async () => ({ ...updated, status: 'running_first_pass' }))
  expect(exposed.sessions.value).not.toBe(last)
  expect(exposed.selected.value?.status).toBe('running_first_pass')

  const launched = {
    ...session,
    id: 'ap-2',
    sessionId: 'ap-2',
    projectRoot,
    updatedAt: '2026-01-01T03:00:00Z',
  } as unknown as AutopilotSessionSnapshot
  const result = await exposed.perform(async () => launched)
  expect(result?.sessionId).toBe('ap-2')
  expect(exposed.selected.value?.sessionId).toBe('ap-2')

  const foreign = await exposed.perform(async () => ({
    ...launched,
    id: 'ap-foreign',
    sessionId: 'ap-foreign',
    projectRoot: '/work/other',
  }))
  expect(foreign).toBeUndefined()
  expect(exposed.selected.value?.sessionId).toBe('ap-2')
})
