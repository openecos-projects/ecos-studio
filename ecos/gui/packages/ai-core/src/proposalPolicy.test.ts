import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { classifyToolProposalPolicy } from './proposalPolicy.js'

it('classifies all 31 canonical tools from the pinned MCP contract', () => {
  const contract = new URL(
    '../../../../../ecos-agent/contracts/mcp_contract.v1.json',
    import.meta.url,
  )
  const { canonicalTools } = JSON.parse(readFileSync(contract, 'utf8')) as {
    canonicalTools: { name: string }[]
  }
  const names = new Set(canonicalTools.map((tool) => tool.name))
  expect(names.size).toBe(31)
  for (const name of names) {
    expect(classifyToolProposalPolicy(name).requiresProposal).toBeTypeOf('boolean')
  }
})

it.each(['ecc_area_estimate', 'ecc_timing_estimate'])('budgets %s', (name) => {
  expect(classifyToolProposalPolicy(name)).toEqual({
    minPolicy: 'candidate',
    requiresProposal: false,
    budgetControlled: true,
  })
})

it('permits read-only PDK inspection', () => {
  expect(classifyToolProposalPolicy('ecc_pdk_inspect')).toEqual({
    minPolicy: 'read-only',
    requiresProposal: false,
  })
})
