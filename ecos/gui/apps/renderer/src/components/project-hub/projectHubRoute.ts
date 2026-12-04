import type { LocationQuery } from 'vue-router'

export function readProjectHubRoute(query: LocationQuery) {
  function read(key: string) {
    const value = query[key]
    const first = Array.isArray(value) ? value[0] : value
    return first?.trim() || ''
  }

  const hubTab = read('hubTab')
  const analysisView = read('analysisView')
  const compareA = read('compareA')
  const compareB = read('compareB')
  const tab: 'config' | 'details' | 'overview' =
    hubTab === 'config' ? 'config' : hubTab === 'details' ? 'details' : 'overview'
  return {
    projectRoot: read('projectRoot'),
    tab,
    overview: analysisView === 'compare' ? ('compare' as const) : ('lineage' as const),
    config: read('configView') === 'sources' ? ('sources' as const) : ('config' as const),
    pair: compareA && compareB ? { a: compareA, b: compareB } : undefined,
    sweepBatch: read('sweepBatch'),
    returnId: read('returnWs'),
    returnPath: read('returnWsPath'),
  }
}
