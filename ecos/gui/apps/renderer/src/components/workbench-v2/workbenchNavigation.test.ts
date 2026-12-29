import { expect, it } from 'vitest'
import {
  analysisForStep,
  analysisTabs,
  analysisTabFor,
  workbenchTabFor,
  workbenchQuery,
  workbenchTabs,
} from './workbenchNavigation'

it('defines five workspace destinations and seven analysis views', () => {
  expect(workbenchTabs).toEqual(['flow', 'logs', 'analysis', 'params', 'signoff'])
  expect(analysisTabs).toEqual([
    'overview',
    'timing',
    'physical',
    'verification',
    'power',
    'convergence',
    'quality',
  ])
  for (const domain of analysisTabs) expect(analysisTabFor(domain)).toBe(domain)
})

it.each([
  ['overview', ['qor', 'unknown', null, undefined]],
  ['timing', ['sta', 'cts', 'drv']],
  ['physical', ['routing', 'placement', 'congestion']],
  [
    'verification',
    ['drc', 'lvs', 'antenna', 'antenna_check', 'antennaCheck', 'lec', 'post_route_lec'],
  ],
  ['power', ['emir', 'rcx']],
  ['convergence', ['trends', 'resources', 'db-trends']],
] as const)('maps legacy queries to %s', (domain, aliases) => {
  for (const alias of aliases) expect(analysisTabFor(alias)).toBe(domain)
})

it('routes persisted step names and repeated flow steps to their domain', () => {
  expect(analysisForStep('timingOptimization')).toBe('timing')
  expect(analysisForStep('macro_placement')).toBe('physical')
  expect(analysisForStep('post_route_lec@2')).toBe('verification')
  expect(analysisForStep('powerAnalysis')).toBe('power')
})

it('redirects retired destinations and removes obsolete keys when navigating', () => {
  expect(workbenchTabFor({ tab: 'iterations' })).toBe('params')
  expect(workbenchTabFor({ tab: 'analysis', analysisTab: 'checklist' })).toBe('signoff')
  expect(workbenchTabFor({ analysisTab: 'checklist' })).toBe('signoff')
  expect(workbenchTabFor({ insight: 'checklist' })).toBe('signoff')
  expect(workbenchTabFor({ insight: 'lvs' })).toBe('analysis')
  expect(workbenchTabFor({ analysisTab: 'drc' })).toBe('analysis')
  expect(
    workbenchQuery(
      { workspaceId: 'gcd', insight: 'checklist', step: 'sta', analysisTab: 'qor' },
      'analysis',
    ),
  ).toEqual({
    workspaceId: 'gcd',
    tab: 'analysis',
    analysisTab: 'overview',
  })
})
