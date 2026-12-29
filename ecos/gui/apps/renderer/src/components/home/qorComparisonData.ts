import type { QorScalarStatus } from '@ecos-studio/shared'

export function formatQorScore(score: number | null | undefined): string {
  return score?.toFixed(1) ?? 'NR'
}

export function qorScoreTone(
  scalarStatus: QorScalarStatus | null | undefined,
): 'green' | 'yellow' | 'orange' | 'red' | 'unrated' {
  switch (scalarStatus) {
    case 'GREEN':
      return 'green'
    case 'YELLOW':
      return 'yellow'
    case 'ORANGE':
      return 'orange'
    case 'RED':
    case 'FAIL':
      return 'red'
    default:
      return 'unrated'
  }
}
