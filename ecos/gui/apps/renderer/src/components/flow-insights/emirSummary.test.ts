import { describe, expect, it } from 'vitest'

import { parseEmirChecklist } from './emirSummary'

const TECHNOLOGY = {
  id: 'quality.emir.technology',
  state: 'warning',
  summary:
    'EMIR uses the packaged placeholder technology file; its IR/EM numbers are not foundry signoff data.',
}

const SUPPLY = {
  id: 'quality.emir.supply_coverage',
  state: 'pass',
  summary: 'Every PG pin is mapped to a supply source.',
}

describe('parseEmirChecklist', () => {
  it('extracts the EMIR provenance items from the checklist findings', () => {
    const summary = parseEmirChecklist([
      { id: 'flow.emir.completed', state: 'warning', summary: 'advisory' },
      TECHNOLOGY,
      SUPPLY,
    ])

    expect(summary).toEqual({
      technology: { state: 'warning', summary: TECHNOLOGY.summary },
      supplyCoverage: { state: 'pass', summary: SUPPLY.summary },
    })
  })

  it('reports an unknown counterpart when only one item is present', () => {
    const summary = parseEmirChecklist([TECHNOLOGY])

    expect(summary?.technology.state).toBe('warning')
    expect(summary?.supplyCoverage.state).toBe('unknown')
  })

  it('returns null without EMIR provenance items', () => {
    expect(parseEmirChecklist([{ id: 'quality.antenna.coverage' }])).toBeNull()
    expect(parseEmirChecklist(undefined)).toBeNull()
    expect(parseEmirChecklist('not a list')).toBeNull()
  })

  it('ignores malformed findings instead of failing the panel', () => {
    const summary = parseEmirChecklist([null, 'text', 42, { id: 7 }, SUPPLY])

    expect(summary?.supplyCoverage.state).toBe('pass')
    expect(summary?.technology.state).toBe('unknown')
  })
})
