import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AiRunnerService } from './runnerService'
import { TestRunner } from './runnerTestKit'

let h: TestRunner
let services: AiRunnerService[]

beforeEach(async () => {
  services = []
  h = new TestRunner()
  await h.start()
})

afterEach(async () => {
  for (const service of services) service.clearWindow(1)
  await h.dispose()
})

function createService(recentPaths: () => Promise<string[]>) {
  const service = new AiRunnerService({
    paths: h.paths,
    recentPaths,
    authorize: async () => {
      throw Error('Unauthorized root')
    },
    profiles: { turn: vi.fn() },
  })
  services.push(service)
  return service
}

it('matches recent project and workspace paths using path containment instead of raw slash concatenation', async () => {
  h.respond = () => 'running'
  await h.client.startSession(h.auto())
  await vi.waitFor(() => expect(h.launched).toHaveLength(1))

  const cases: Array<{ label: string; paths: string[]; expectedCount: number }> = [
    { label: 'exact root', paths: [h.root], expectedCount: 1 },
    { label: 'root with trailing slash', paths: [h.root + '/'], expectedCount: 1 },
    {
      label: 'descendant workspace path',
      paths: [join(h.root, 'build', 'main')],
      expectedCount: 1,
    },
    {
      label: 'descendant workspace with trailing slash',
      paths: [join(h.root, 'build', 'main') + '/'],
      expectedCount: 1,
    },
    {
      label: 'sibling prefix and invalid relative paths',
      paths: [h.root + '-other', join(h.root + '2', 'build', 'main'), '', 'build/main'],
      expectedCount: 0,
    },
  ]

  for (const testCase of cases) {
    const service = createService(async () => testCase.paths)
    const summaries = await service.getActiveOperationSummaries(1)
    expect({ label: testCase.label, count: summaries.length }).toEqual({
      label: testCase.label,
      count: testCase.expectedCount,
    })
    if (testCase.expectedCount > 0) {
      expect(summaries[0]).toMatchObject({
        sessionId: 'auto',
        projectRoot: h.root,
        workspaceId: 'main',
      })
    }
  }
})
