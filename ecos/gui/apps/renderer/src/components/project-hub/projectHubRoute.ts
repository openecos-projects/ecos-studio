import type { LocationQuery } from 'vue-router'

export type ProjectHubTab = 'config' | 'details' | 'overview' | 'sources'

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
  const tab: ProjectHubTab =
    hubTab === 'config' || hubTab === 'details' || hubTab === 'sources'
      ? hubTab
      : 'overview'
  const file = query.file
  const initialFile = (Array.isArray(file) ? file[0] : file) || undefined
  const line = read('line')
  const initialLine =
    /^\d+$/.test(line) && Number.isSafeInteger(Number(line)) && Number(line) > 0
      ? Number(line)
      : undefined
  return {
    projectRoot: read('projectRoot'),
    tab,
    initialFile,
    initialLine,
    overview: analysisView === 'compare' ? ('compare' as const) : ('lineage' as const),
    config: read('configView') === 'sources' ? ('sources' as const) : ('config' as const),
    pair: compareA && compareB ? { a: compareA, b: compareB } : undefined,
    sweepBatch: read('sweepBatch'),
    returnId: read('returnWs'),
    returnPath: read('returnWsPath'),
  }
}
