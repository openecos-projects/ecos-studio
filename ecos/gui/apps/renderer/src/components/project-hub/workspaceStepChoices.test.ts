import { expect, it } from 'vitest'
import type { ProjectWorkspaceFlowState } from '@ecos-studio/shared'
import type { ProjectWorkspace } from '@/utils/projectManagement'
import { workspaceStepChoices } from './workspaceStepChoices'

const workspace = {
  startStep: 'Synthesis',
  endStep: 'Harden',
} as unknown as ProjectWorkspace

it('marks the filler target disabled with the ECC reason from flow state', () => {
  const flow = {
    steps: { placement: 'success', filler: 'success', drc: 'unstart' },
  } as unknown as ProjectWorkspaceFlowState

  const choices = workspaceStepChoices(workspace, flow)
  const filler = choices.find((choice) => choice.id === 'filler')

  expect(filler).toMatchObject({
    completed: true,
    disabled: true,
    disabledReason: 'ECC filler backend is not implemented in the current runtime',
  })
  expect(choices.find((choice) => choice.id === 'placement')?.disabled).toBeUndefined()
})

it('marks the filler target disabled in the registry-derived fallback', () => {
  const choices = workspaceStepChoices(workspace)
  const filler = choices.find((choice) => choice.id === 'filler')

  expect(filler?.disabled).toBe(true)
  expect(filler?.disabledReason).toBe(
    'ECC filler backend is not implemented in the current runtime',
  )
})
