import type { LocationQuery, LocationQueryRaw } from 'vue-router'
import { stepToken } from './workspaceJourney'

export const workbenchTabs = ['flow', 'logs', 'analysis', 'params', 'signoff'] as const
export const analysisTabs = [
  'overview',
  'timing',
  'physical',
  'verification',
  'power',
  'convergence',
  'quality',
] as const
export type WorkbenchTab = (typeof workbenchTabs)[number]
export type AnalysisTab = (typeof analysisTabs)[number]

export function analysisTabFor(value: unknown): AnalysisTab {
  if (typeof value !== 'string') return 'overview'
  if (['sta', 'cts', 'drv'].includes(value)) return 'timing'
  if (['routing', 'placement', 'congestion'].includes(value)) return 'physical'
  if (
    [
      'drc',
      'lvs',
      'antenna',
      'antenna_check',
      'antennaCheck',
      'lec',
      'post_route_lec',
    ].includes(value)
  )
    return 'verification'
  if (['emir', 'rcx'].includes(value)) return 'power'
  if (['trends', 'resources', 'db-trends'].includes(value)) return 'convergence'
  return analysisTabs.find((tab) => tab === value) ?? 'overview'
}

export function analysisForStep(step: string): AnalysisTab {
  const id = stepToken(step)
  if (/sta$|timing|cts|clock|drv|diffsizing/.test(id)) return 'timing'
  if (/drc|lvs|antenna|lec/.test(id)) return 'verification'
  if (/power|emir|rcx/.test(id)) return 'power'
  if (/rout|place|floor|legal|congestion/.test(id)) return 'physical'
  return analysisTabFor(id)
}

export function workbenchTabFor(query: LocationQuery): WorkbenchTab {
  const analysis = query.tab === 'analysis' || (!query.tab && Boolean(query.analysisTab))
  if (query.insight === 'checklist' || (analysis && query.analysisTab === 'checklist'))
    return 'signoff'
  if (query.tab === 'iterations') return 'params'
  if (query.insight || analysis) return 'analysis'
  return workbenchTabs.find((tab) => tab === query.tab) ?? 'flow'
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
    ...(tab === 'analysis' ? { analysisTab: options.analysis ?? 'overview' } : {}),
    ...(options.step ? { step: options.step } : {}),
  }
}
