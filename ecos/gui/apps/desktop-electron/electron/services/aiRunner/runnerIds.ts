import { sha256 } from '../rtlPatch'
export function runIdFor(id: string, key: string) {
  const h = sha256(JSON.stringify([id, key]))
  return [
    h.slice(0, 8),
    h.slice(8, 12),
    '5' + h.slice(13, 16),
    '8' + h.slice(17, 20),
    h.slice(20, 32),
  ].join('-')
}
