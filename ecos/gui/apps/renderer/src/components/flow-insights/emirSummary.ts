/**
 * EMIR power-integrity provenance from the workspace checklist findings.
 *
 * The emir step publishes two checklist items (quality.emir.technology and
 * quality.emir.supply_coverage) that say what its IR/EM numbers are made of:
 * foundry technology data or the packaged placeholder, and whether every PG
 * pin is mapped to a supply source. The panel surfaces them; it never
 * interprets the numbers themselves.
 */

export interface EmirProvenanceItem {
  state: string
  summary: string
}

export interface EmirSummaryModel {
  technology: EmirProvenanceItem
  supplyCoverage: EmirProvenanceItem
}

const EMIR_ITEM_IDS = {
  technology: 'quality.emir.technology',
  supplyCoverage: 'quality.emir.supply_coverage',
} as const

function findItem(findings: unknown[], id: string): EmirProvenanceItem | null {
  for (const entry of findings) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const item = entry as Record<string, unknown>
    if (item.id !== id) continue
    const state = typeof item.state === 'string' ? item.state : 'unknown'
    const summary = typeof item.summary === 'string' ? item.summary : ''
    return { state, summary }
  }
  return null
}

export function parseEmirChecklist(findings: unknown): EmirSummaryModel | null {
  if (!Array.isArray(findings)) return null
  const technology = findItem(findings, EMIR_ITEM_IDS.technology)
  const supplyCoverage = findItem(findings, EMIR_ITEM_IDS.supplyCoverage)
  if (!technology && !supplyCoverage) return null
  return {
    technology: technology ?? {
      state: 'unknown',
      summary: 'EMIR technology data is unknown.',
    },
    supplyCoverage: supplyCoverage ?? {
      state: 'unknown',
      summary: 'EMIR supply coverage is unknown.',
    },
  }
}
