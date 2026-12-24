import { expect, it } from 'vitest'
import type {
  ReadSection,
  WorkspaceChecklistSummary,
  WorkspaceFlowSummary,
} from '@ecos-studio/shared'
import { fixture } from './engineering-analysis/fixture'
import { enrichMacroGds } from './backendWorkspaceMacroGds'

it('reports missing masters even after successful Filler, without guessing names from legacy reports', async (ctx) => {
  const { workspacePath, put } = await fixture(ctx)
  const flow: ReadSection<WorkspaceFlowSummary> = {
    status: 'ready',
    issues: [],
    data: {
      steps: [{ stepId: 'filler', name: 'filler', order: 12, state: 'succeeded' }],
    },
  }
  const checklist: ReadSection<WorkspaceChecklistSummary> = {
    status: 'ready',
    issues: [],
    data: { findings: [] },
  }
  const report = '12_filler_ecc/output/chip_filler.merge.json'
  const params = { pdk_overrides: { lefs: ['/project/macros/sram/SRAM.lef'] } }
  await put(report, { status: 'complete', missing_count: 0 })
  await enrichMacroGds(workspacePath, flow, checklist, params)
  expect(checklist.data.findings).toEqual([])
  await put(report, { status: 'partial', missing_count: 1 })
  await enrichMacroGds(workspacePath, flow, checklist, params)
  expect(checklist.data.findings[0]).toMatchObject({
    blocked: true,
    step: 'filler',
    summary: expect.stringContaining('Check macro LEF: SRAM.lef'),
  })
  checklist.data.findings.unshift({
    ...checklist.data.findings[0],
    step: 'harden',
    summary: 'Harden failed',
  })
  await put(report, {
    status: 'partial',
    unmerged_abstract_masters: [{ master: 'RAM64', instance_count: 2 }],
  })
  await enrichMacroGds(workspacePath, flow, checklist, params)
  expect(checklist.data.findings).toMatchObject([
    { step: 'harden', summary: 'Harden failed' },
    {
      id: 'quality.gds.macro_complete',
      step: 'filler',
      summary: expect.stringContaining('RAM64 × 2'),
    },
  ])
})
