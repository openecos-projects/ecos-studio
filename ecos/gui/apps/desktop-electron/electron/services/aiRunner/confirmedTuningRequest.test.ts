import { it, expect } from 'vitest'
import { confirmedTuningRequest } from './confirmedTuningRequest'
const args = {
  projectId: '.',
  workspaceId: 'main',
  action: 'start',
  plannerMode: 'deterministic',
  maxRounds: 2,
  candidatesPerRound: 3,
  maxWallSec: 14400,
  targets: { maxPowerMw: 20 },
}
const proposal = {
  id: 'p',
  status: 'pending',
  tool: 'ecc_tune_session',
  summary: 'launch',
  args,
} as const
it('keeps the approved scope, limits, planner and budget when converting the ECC proposal', () => {
  expect(confirmedTuningRequest('/root', proposal)).toMatchObject({
    projectRoot: '/root',
    sourceWorkspaceId: 'main',
    plannerMode: 'deterministic',
    budget: { maxRounds: 2, candidatesPerRound: 3, maxWallSec: 14400 },
    targets: { maxPowerMw: 20, fromStep: 'synthesis', toStep: 'sta' },
  })
  for (const edit of [
    { maxRounds: 50 },
    { projectId: 'other' },
    { plannerMode: 'managed_llm' },
    { targets: { fromStep: 'synthesis' } },
    { workspaceId: '../other' },
  ]) {
    expect(() =>
      confirmedTuningRequest('/root', { ...proposal, args: { ...args, ...edit } }),
    ).toThrow(
      'projectId' in edit || 'plannerMode' in edit
        ? 'Invalid tuning proposal'
        : 'Invalid runner input',
    )
  }
})
