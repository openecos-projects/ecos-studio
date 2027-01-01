import { beforeEach, expect, it, vi } from 'vitest'
import type {
  EccWorkspaceStepConfigurationReadResult,
  WorkspaceIterationSnapshot,
} from '@ecos-studio/shared'
import { readWorkspaceStepConfigurationApi } from '@/api/workspace'
import {
  createStepConfigSession,
  workspaceParameterKey,
} from '@/components/step-config/stepConfigSession'
import { prepareSnapshot } from './workbenchSnapshots'

vi.mock('@/api/workspace', () => ({ readWorkspaceStepConfigurationApi: vi.fn() }))

const snapshot: WorkspaceIterationSnapshot = {
  id: 'snapshot',
  workspaceId: 'ws_1',
  label: 'Placement experiment',
  createdAt: '2026-12-05T00:00:00Z',
  sets: ['placement:place.target_density=0.72'],
}
const steps = [{ id: 'place', state: 'unstart' }] as const

beforeEach(() => {
  vi.mocked(readWorkspaceStepConfigurationApi).mockImplementation(
    async ({ step }) =>
      ({
        status: 'available',
        stepId: step,
        workspaceRevision: 4,
        parameters: [{ param: 'place.target_density', value: 0.6, type: 'float' }],
      }) as EccWorkspaceStepConfigurationReadResult,
  )
})

it('restores scoped PlaceOpt values using the normal step config drafts', async () => {
  expect(workspaceParameterKey('place', 'place.target_density')).toBe(
    'placement:place.target_density',
  )
  const apply = await prepareSnapshot(snapshot, steps, 'handle', 4)
  const session = createStepConfigSession()
  apply(session)
  expect(
    [...session.pending.value.values()]
      .flat()
      .map(({ persistedStepId, after }) => [persistedStepId, after]),
  ).toEqual([['place', 0.72]])
})

it('keeps historical scopes read-only', async () => {
  await expect(
    prepareSnapshot(
      snapshot,
      [...steps, { id: 'diff_opt', state: 'unstart' }],
      'handle',
      4,
    ),
  ).rejects.toThrow('read-only')
})

it('accepts legacy unscoped snapshots and refuses to stage an unavailable parameter', async () => {
  const apply = await prepareSnapshot(
    { ...snapshot, sets: ['place.target_density=0.7'] },
    steps,
    'handle',
    4,
  )
  const session = createStepConfigSession()
  apply(session)
  expect([...session.pending.value.values()].flat()).toMatchObject([
    { persistedStepId: 'place', after: 0.7 },
  ])
  await expect(
    prepareSnapshot({ ...snapshot, sets: ['cts.max_fanout=8'] }, steps, 'handle', 4),
  ).rejects.toThrow('cts.max_fanout')
})
