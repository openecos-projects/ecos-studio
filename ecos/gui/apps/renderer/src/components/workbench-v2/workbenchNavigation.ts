import type { LocationQuery, LocationQueryRaw } from 'vue-router'

export const workbenchTabs = [
  'flow',
  'logs',
  'analysis',
  'params',
  'iterations',
  'signoff',
] as const
export const analysisTabs = [
  'qor',
  'timing',
  'drc',
  'lvs',
  'antenna',
  'power',
  'checklist',
  'trends',
] as const
export type WorkbenchTab = (typeof workbenchTabs)[number]
export type AnalysisTab = (typeof analysisTabs)[number]
export function analysisTabFor(value: unknown): AnalysisTab {
  if (value === 'emir') return 'power'
  if (value === 'antenna_check' || value === 'antennaCheck') return 'antenna'
  if (value === 'resources' || value === 'db-trends') return 'trends'
  return analysisTabs.find((tab) => tab === value) ?? 'qor'
}
export function workbenchTabFor(query: LocationQuery): WorkbenchTab {
  return query.insight
    ? 'analysis'
    : (workbenchTabs.find((tab) => tab === query.tab) ?? 'flow')
}
export function workbenchQuery(
  query: LocationQuery,
  tab: WorkbenchTab,
  options: { analysis?: AnalysisTab; step?: string } = {},
): LocationQueryRaw {
  const {
    insight: _insight,
    tab: _tab,
    analysisTab: _analysisTab,
    step: _step,
    ...rest
  } = query
  return {
    ...rest,
    tab,
    ...(tab === 'analysis' ? { analysisTab: options.analysis ?? 'qor' } : {}),
    ...(options.step ? { step: options.step } : {}),
  }
}
