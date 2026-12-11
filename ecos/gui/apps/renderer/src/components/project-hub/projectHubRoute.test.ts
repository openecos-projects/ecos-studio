import { describe, expect, it } from 'vitest'
import type { LocationQuery } from 'vue-router'
import { readProjectHubRoute, type ProjectHubTab } from './projectHubRoute'

describe('Project Hub deep links', () => {
  it.each([
    [{ hubTab: 'analysis', compareA: 'a', compareB: 'b' }, 'overview'],
    [{ hubTab: 'analysis', compareA: 'a' }, 'overview'],
    [{ hubTab: 'analysis', analysisView: 'compare' }, 'overview'],
    [
      { hubTab: 'analysis', sweepBatch: 'freq', compareA: 'a', compareB: 'b' },
      'overview',
    ],
    [{ hubTab: 'details' }, 'config'],
    [{ hubTab: 'config' }, 'config'],
    [{ hubTab: 'config', configView: 'sources' }, 'sources'],
    [{ hubTab: 'sources' }, 'sources'],
    [{ hubTab: 'compare' }, 'overview'],
    [{ hubTab: 'overview' }, 'overview'],
  ] satisfies [LocationQuery, ProjectHubTab][])('maps %j to %s', (query, tab) => {
    expect(readProjectHubRoute(query).tab).toBe(tab)
  })

  it('preserves compareA and compareB pair for the parameter diff popup on overview', () => {
    expect(
      readProjectHubRoute({
        projectRoot: '/projects/gcd',
        hubTab: 'overview',
        compareA: 'ws_base',
        compareB: 'ws_opt',
      }),
    ).toMatchObject({
      projectRoot: '/projects/gcd',
      tab: 'overview',
      pair: { a: 'ws_base', b: 'ws_opt' },
    })
  })

  it('preserves the source location and return workspace from a legacy Config link', () => {
    expect(
      readProjectHubRoute({
        projectRoot: '/projects/gcd',
        hubTab: 'config',
        configView: 'sources',
        file: ['rtl/top module.v', 'ignored'],
        line: '42',
        returnWs: 'ws_01',
        returnWsPath: '/projects/gcd/ws_01',
      }),
    ).toMatchObject({
      projectRoot: '/projects/gcd',
      tab: 'sources',
      initialFile: 'rtl/top module.v',
      initialLine: 42,
      returnId: 'ws_01',
      returnPath: '/projects/gcd/ws_01',
    })
  })
})
