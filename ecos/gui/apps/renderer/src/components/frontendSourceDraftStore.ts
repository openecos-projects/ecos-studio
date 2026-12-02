import { reactive } from 'vue'
import { useFrontendSourceTabs } from './frontendSourceTabs'

interface SourceDraft {
  content: string
  savedContent: string
  dirty: boolean
  saveToken?: { id: number; content: string }
}

function createSourceSession() {
  return {
    sourceTabs: useFrontendSourceTabs(),
    drafts: reactive(new Map<string, SourceDraft>()),
  }
}

const sessions = new Map<string, ReturnType<typeof createSourceSession>>()
let nextSaveToken = 0

export function frontendSourceDraftScope(workspacePath?: string, sessionId?: string) {
  const path = (workspacePath ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
  return `${path}:${sessionId ?? ''}`
}

export function frontendSourceDraftSession(scope: string) {
  let session = sessions.get(scope)
  if (!session) {
    session = createSourceSession()
    sessions.set(scope, session)
  }
  return session
}

export function clearFrontendSourceDraftSession(scope: string): void {
  sessions.delete(scope)
}

export function clearFrontendSourceDraftsForWorkspace(workspacePath: string): void {
  const prefix = frontendSourceDraftScope(workspacePath)
  for (const scope of sessions.keys()) {
    if (scope.slice(0, scope.lastIndexOf(':') + 1) === prefix) sessions.delete(scope)
  }
}

export function clearFrontendSourceDraftsForSession(sessionId: string): void {
  for (const scope of sessions.keys()) {
    if (scope.slice(scope.lastIndexOf(':') + 1) === sessionId) sessions.delete(scope)
  }
}

export function clearAllFrontendSourceDrafts(): void {
  sessions.clear()
}

export function hasFrontendSourceDraftSession(scope: string): boolean {
  return sessions.has(scope)
}

export function beginFileSave(scope: string, filePath: string): number | undefined {
  const draft = sessions.get(scope)?.drafts.get(filePath)
  if (!draft || draft.saveToken !== undefined) return
  draft.saveToken = { id: ++nextSaveToken, content: draft.content }
  return draft.saveToken.id
}

export function markFileSaved(
  scope: string,
  filePath: string,
  writtenContent: string,
  saveToken: number,
): void {
  const session = sessions.get(scope)
  const draft = session?.drafts.get(filePath)
  if (!session || !draft || draft.saveToken?.id !== saveToken) return
  draft.savedContent = writtenContent
  draft.dirty = draft.content !== writtenContent
  session.sourceTabs.setDirty(filePath, draft.dirty)
}

export function finishFileSave(scope: string, filePath: string, saveToken: number): void {
  const draft = sessions.get(scope)?.drafts.get(filePath)
  if (draft?.saveToken?.id === saveToken) draft.saveToken = undefined
}
