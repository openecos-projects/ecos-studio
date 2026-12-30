import { RtlIndex } from './rtlIndex'
import type { RtlDocument, RtlQuery } from './rtlTypes'

export interface IndexRequest {
  id: number
  documents?: RtlDocument[]
  updates?: RtlDocument[]
  defines?: string[]
  request: RtlQuery
}

let index: RtlIndex | undefined
self.onmessage = ({ data }: MessageEvent<IndexRequest>) => {
  const { documents, defines, request, id } = data
  if (documents) index = new RtlIndex(documents, defines)
  if (!index) throw new Error('Missing RTL source index')
  for (const doc of data.updates ?? []) index.update(doc)
  self.postMessage({ id, answer: index.query(request) })
}
