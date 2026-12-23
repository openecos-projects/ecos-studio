import { inject, watchEffect, onUnmounted } from 'vue'
import type { InjectionKey, ShallowRef } from 'vue'
import type { LocationQuery } from 'vue-router'
import type { RtlReviewIssue } from './reviewDiagnostics'
import { record, text } from './reviewMeasurements'

export const sections = {
  prepare: [
    ['configuration', 'Configuration'],
    ['inputs', 'RTL inputs'],
    ['contracts', 'Interfaces'],
    ['runtime', 'Runtime plan'],
  ],
  review: [
    ['source', 'Source scan'],
    ['yosys_precheck', 'Structure'],
    ['cdc', 'CDC'],
    ['rdc', 'RDC'],
    ['rtl_buddy_cdc', 'CDC advisory'],
    ['mapping', 'Mapping & area'],
    ['equivalence', 'Equivalence'],
    ['timing', 'Timing'],
    ['power', 'Power'],
  ],
} as const

export function stageSections(stage: string) {
  return stage === 'prepare' || stage === 'review' ? sections[stage] : []
}

export function sectionLink(stage: string, query: LocationQuery, id?: string) {
  const next = { ...query }
  if (id) next.feSection = id
  else delete next.feSection
  return { path: '/workspace/' + stage, query: next }
}

export type SectionBadge = { label: string; tone: 'good' | 'bad' | 'warn' | 'muted' }
export type SectionBadges = Record<string, SectionBadge>
export const sectionBadgesKey: InjectionKey<ShallowRef<SectionBadges>> =
  Symbol('frontend sections')

export function info(label: string): SectionBadge {
  return { label, tone: 'muted' }
}

export const reviewChecks = [
  ['yosys_precheck', 'Yosys structure'],
  ['clockcross', 'ClockCross CDC / RDC'],
  ['rtl_buddy_cdc', 'rtl-buddy-cdc (advisory)'],
  ['mapping', 'Mapping & area'],
  ['equivalence', 'EQY equivalence'],
  ['timing', 'OpenSTA timing'],
  ['power', 'OpenSTA power'],
] as const

export const outcomes = {
  passed: ['Passed', 'good', 'ri-checkbox-circle-line'],
  violations: ['Violations', 'bad', 'ri-error-warning-line'],
  failed: ['Failed', 'bad', 'ri-close-circle-line'],
  timeout: ['Timeout', 'bad', 'ri-timer-line'],
  unavailable: ['Unavailable', 'warn', 'ri-alert-line'],
  skipped: ['Skipped', 'warn', 'ri-skip-forward-line'],
  partial: ['Partial', 'warn', 'ri-contrast-line'],
  not_requested: ['Not requested', 'muted', 'ri-subtract-line'],
  unknown: ['Unknown', 'muted', 'ri-question-line'],
} as const

export function checkOutcome(scope: Record<string, unknown> | undefined, id: string) {
  const check = record(record(scope?.checks)?.[id])
  const key = text(record(scope?.outcomes)?.[id])
  return text(check?.status) && Object.prototype.hasOwnProperty.call(outcomes, key)
    ? (key as keyof typeof outcomes)
    : 'unknown'
}

function findingBadge(issues: RtlReviewIssue[]): SectionBadge {
  const active = issues.filter((issue) => !issue.waived)
  const errors = active.filter((issue) => issue.severity === 'error').length
  const warnings = active.filter((issue) => issue.severity === 'warning').length
  if (errors)
    return { label: errors + (errors === 1 ? ' error' : ' errors'), tone: 'bad' }
  if (warnings)
    return { label: warnings + (warnings === 1 ? ' warning' : ' warnings'), tone: 'warn' }
  if (issues.length) return info(issues.length + ' listed')
  return info('0 findings')
}

export function reviewBadges(
  scope: Record<string, unknown> | undefined,
  issues: RtlReviewIssue[],
  source: RtlReviewIssue[],
): SectionBadges {
  const badges: SectionBadges = {}
  for (const [id] of sections.review) {
    const crossing = id === 'cdc' || id === 'rdc'
    const outcome = checkOutcome(scope, crossing ? 'clockcross' : id)
    const [label, tone] = outcomes[outcome]
    // ClockCross has one verdict. A violation in one domain says nothing
    // about the other. Show per-domain evidence, never invent a second pass.
    if (id === 'source') badges[id] = findingBadge(source)
    else if (crossing && (outcome === 'passed' || outcome === 'violations'))
      badges[id] = findingBadge(issues.filter((issue) => issue.category === id))
    else badges[id] = { label, tone }
  }
  return badges
}

export function prepareBadges(
  configuration: number,
  rtl: number | undefined,
  contracts: string[],
  runtime: number,
): SectionBadges {
  const loaded = (n: number) => info(n ? n + ' items' : 'No data')
  const tones = contracts.map(prepareStatusTone)
  const contract: SectionBadge = tones.includes('error')
    ? { label: 'Failed', tone: 'bad' }
    : tones.includes('warning')
      ? { label: 'Review', tone: 'warn' }
      : tones.length && tones.every((tone) => tone === 'ok')
        ? { label: 'Passed', tone: 'good' }
        : info('Unknown')
  return {
    configuration: loaded(configuration),
    inputs: info(rtl === undefined ? 'No data' : rtl + (rtl === 1 ? ' file' : ' files')),
    contracts: contract,
    runtime: loaded(runtime),
  }
}

export function publishSectionBadges(read: () => SectionBadges) {
  const target = inject(sectionBadgesKey, null)
  if (!target) return
  watchEffect(() => {
    target.value = read()
  })
  onUnmounted(() => {
    target.value = {}
  })
}

export function prepareStatusTone(
  status: unknown,
): 'ok' | 'warning' | 'error' | 'neutral' {
  const value = String(status || '').toLowerCase()
  if (['ready', 'success', 'ok', 'enabled', 'pass', 'module_only'].includes(value))
    return 'ok'
  if (['failed', 'error', 'missing', 'invalid'].includes(value)) return 'error'
  if (['warning', 'stub', 'disabled', 'pending'].includes(value)) return 'warning'
  return 'neutral'
}
