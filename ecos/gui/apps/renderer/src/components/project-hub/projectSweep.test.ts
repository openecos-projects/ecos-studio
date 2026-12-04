import { expect, it, vi } from 'vitest'
import type {
  ProjectManagementProject,
  ProjectWorkspace,
} from '@/utils/projectManagement'
import { createProjectHubFork } from './projectHubWorkspaces'
import { createProjectSweep } from './projectSweep'
import { planRecipeSweep } from './sweepPlanner'

vi.mock('./projectHubWorkspaces', () => ({ createProjectHubFork: vi.fn() }))

it('creates both variants from the same source and records a partial sweep', async () => {
  const { plan } = planRecipeSweep({
    sourceWorkspaceId: 'ws_1',
    prefix: 'timing',
    occupiedIds: ['TIMING_A'],
    changes: [
      { key: 'placement:place.target_density', current: 0.6, proposed: 0.7 },
      { key: 'cts.max_fanout', current: 20, proposed: 16 },
    ],
  })
  expect(plan?.fromStep).toBe('Place')
  expect(plan?.variants).toEqual([
    {
      id: 'timing_a_2',
      sets: ['placement:place.target_density=0.6', 'cts.max_fanout=20'],
    },
    { id: 'timing_b', sets: ['placement:place.target_density=0.7', 'cts.max_fanout=16'] },
  ])
  const project = { path: '/project' } as ProjectManagementProject
  const source = { id: 'ws_1' } as ProjectWorkspace
  const save = vi.fn(async () => {})
  vi.mocked(createProjectHubFork)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('failed'))
  const result = await createProjectSweep(project, source, plan!, save)
  expect(result.created).toBe(1)
  expect(result.failures).toEqual(['timing_b: failed'])
  expect(createProjectHubFork).toHaveBeenNthCalledWith(
    1,
    project,
    source,
    'Place',
    plan!.variants[0],
  )
  expect(createProjectHubFork).toHaveBeenNthCalledWith(
    2,
    project,
    source,
    'Place',
    plan!.variants[1],
  )
  expect(save).toHaveBeenNthCalledWith(1, { sweepBatches: [result.batch] })
  expect(save).toHaveBeenNthCalledWith(2, {
    iterations: [
      expect.objectContaining({ workspaceId: 'timing_a_2', source: 'recipe' }),
    ],
  })
})
