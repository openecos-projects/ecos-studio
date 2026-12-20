import { existsSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { classifyToolProposalPolicy } from './proposalPolicy.js'

it('classifies every canonical tool in the host’s pinned MCP contract', () => {
  const snapshot = new URL(
    '../../../upstream/ecos-agent/mcp_contract.v1.json',
    import.meta.url,
  )
  const web = existsSync(snapshot)
  const contract = web
    ? snapshot
    : new URL('../../../../../ecos-agent/contracts/mcp_contract.v1.json', import.meta.url)
  const { canonicalTools } = JSON.parse(readFileSync(contract, 'utf8')) as {
    canonicalTools: { name: string }[]
  }
  const names = new Set(canonicalTools.map((tool) => tool.name))
  expect(names.size).toBe(web ? 28 : 31)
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

it.each([
  'ecc_pdk_inspect',
  'ecc_area_estimate_status',
  'ecc_area_estimate_get',
  'ecc_area_what_if',
  'ecc_timing_estimate_get',
  'ecc_timing_what_if',
])('permits read-only %s', (name) => {
  expect(classifyToolProposalPolicy(name)).toEqual({
    minPolicy: 'read-only',
    requiresProposal: false,
  })
})
