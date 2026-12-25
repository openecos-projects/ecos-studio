import type { FrontendSourceLocation } from '@/utils/frontendQor'

export interface RtlReviewIssue {
  file?: string
  code?: string
  message?: string
  sourceLocation?: FrontendSourceLocation
  severity: 'error' | 'warning' | 'info'
  category: string
  title: string
  detail: string
  source?: string
  line?: number
  column?: number
  anchor?: string
  evidence?: Record<string, unknown>
  recommendation?: string
  fingerprint?: string
  confidence?: string
  origin?: string
  ownership?: string
  status?: string
  waived?: boolean
  waiver?: { reason?: string }
}

export interface ReviewFinding extends RtlReviewIssue {
  key: string
  target: string
  location: string
  ambiguous: boolean
  evidenceLabel: string
}

export function initialReviewFilters() {
  return { query: '', severity: 'all', key: '' }
}

// A basename alone cannot distinguish e.g. rtl/core/top.sv and rtl/io/top.sv.
// Preserve absolute paths for the existing workspace access checks in Electron.
export function resolveReviewSource(source: string, paths: string[], root: string) {
  const path = source
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
  if (!path || /^(?:\/|[A-Za-z]:\/)/.test(path)) return { target: path, ambiguous: false }
  const direct = root ? root.replace(/\/$/, '') + '/' + path : path
  const candidates = new Set(paths.map((item) => item.replace(/\\/g, '/')))
  if (candidates.has(direct)) return { target: direct, ambiguous: false }
  const matches = [...candidates].filter(
    (item) => item === path || item.endsWith('/' + path),
  )
  if (matches.length > 1) return { target: '', ambiguous: true }
  return { target: matches[0] || direct, ambiguous: false }
}
