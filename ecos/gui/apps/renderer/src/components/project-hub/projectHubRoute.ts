import type { LocationQuery } from 'vue-router'

export type ProjectHubTab = 'overview' | 'compare' | 'sources' | 'config'

export function readProjectHubRoute(query: LocationQuery) {
  function read(key: string) {
    const value = query[key]
    const first = Array.isArray(value) ? value[0] : value
    return first?.trim() || ''
  }

  const hubTab = read('hubTab')
  const compareA = read('compareA')
  const compareB = read('compareB')
  const pair = compareA && compareB ? { a: compareA, b: compareB } : undefined
  const sweepBatch = read('sweepBatch')
  let tab: ProjectHubTab = 'overview'
  if (hubTab === 'sources' || (hubTab === 'config' && read('configView') === 'sources')) {
    tab = 'sources'
  } else if (hubTab === 'config' || hubTab === 'details') {
    tab = 'config'
  } else if (hubTab === 'compare' || (hubTab === 'analysis' && pair && !sweepBatch)) {
    tab = 'compare'
  }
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
    pair,
    sweepBatch,
    returnId: read('returnWs'),
    returnPath: read('returnWsPath'),
  }
}
