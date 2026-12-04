import {
  createEmptyStudioMeta,
  mergeStudioMeta,
  normalizeProjectStudioMeta,
  type ProjectStudioMeta,
  type StudioMetaApi,
} from '@ecos-studio/shared'
import { toDesktopBridgeData } from './desktopPayload'

const session = new Map<string, ProjectStudioMeta>()

function storageKey(root: string): string {
  return `ecos:studio-meta:${root}`
}

function readLocal(root: string): ProjectStudioMeta {
  try {
    const stored = globalThis.localStorage?.getItem(storageKey(root))
    if (stored) return normalizeProjectStudioMeta(JSON.parse(stored))
  } catch {
    // Storage may be blocked, or the stored development fixture may be malformed.
  }
  return session.get(root) ?? createEmptyStudioMeta()
}

export const studioMetaApi: StudioMetaApi = {
  async read(root) {
    return globalThis.window?.ecosDesktop?.studioMeta?.read(root) ?? readLocal(root)
  },
  async update(root, patch) {
    const desktop = globalThis.window?.ecosDesktop?.studioMeta
    if (desktop) return await desktop.update(root, toDesktopBridgeData(patch))
    const next = mergeStudioMeta(readLocal(root), patch)
    session.set(root, next)
    try {
      globalThis.localStorage?.setItem(storageKey(root), JSON.stringify(next))
    } catch {
      // Keep the project metadata available for the current session.
    }
    return next
  },
}
