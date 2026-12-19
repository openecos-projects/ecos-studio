import { markRaw, type Component } from 'vue'
import type {
  DiagnosticAction,
  DiagnosticEvidence,
  DiagnosticRecord,
} from '@ecos/error-core'

export type EvidenceRendererMap = ReadonlyMap<string, Component>

export interface ActionExecutionContext {
  readonly action: DiagnosticAction
  readonly record: DiagnosticRecord
}

export type ActionHandler = (context: ActionExecutionContext) => void | Promise<void>

export interface ActionHandlerRegistry {
  readonly register: (actionId: string, handler: ActionHandler) => void
  readonly has: (actionId: string) => boolean
  readonly invoke: (
    action: DiagnosticAction,
    record: DiagnosticRecord,
  ) => Promise<{ executed: boolean; reason?: string }>
  readonly listRegisteredIds: () => readonly string[]
}

const VALID_ACTION_ID_RE = /^[a-z][a-z0-9_]{1,63}$/

export function createEvidenceRendererRegistry(
  entries: ReadonlyArray<readonly [string, Component]> = [],
): EvidenceRendererMap {
  const map = new Map<string, Component>()
  for (const [evidenceType, component] of entries) {
    if (typeof evidenceType === 'string' && evidenceType.trim().length > 0) {
      map.set(evidenceType, markRaw(component))
    }
  }
  return map
}

export function resolveEvidenceRenderer(
  registry: EvidenceRendererMap | undefined,
  evidence: DiagnosticEvidence,
  fallback: Component,
): Component {
  if (!registry || typeof evidence.type !== 'string') {
    return fallback
  }
  return registry.get(evidence.type) ?? fallback
}

/**
 * Closed-set declarative action handler registry (SPI-12).
 * Only explicitly registered product-side action IDs may execute; unknown or
 * arbitrary shell/JS payloads are rejected with executed=false.
 */
export function createActionHandlerRegistry(
  initial: ReadonlyArray<readonly [string, ActionHandler]> = [],
): ActionHandlerRegistry {
  const handlers = new Map<string, ActionHandler>()

  function register(actionId: string, handler: ActionHandler): void {
    if (!VALID_ACTION_ID_RE.test(actionId)) {
      throw new Error(
        `Invalid action id '${actionId}': must match ${VALID_ACTION_ID_RE.source}`,
      )
    }
    handlers.set(actionId, handler)
  }

  for (const [id, fn] of initial) {
    register(id, fn)
  }

  async function invoke(
    action: DiagnosticAction,
    record: DiagnosticRecord,
  ): Promise<{ executed: boolean; reason?: string }> {
    if (!VALID_ACTION_ID_RE.test(action.id)) {
      return { executed: false, reason: 'invalid_action_id' }
    }
    const handler = handlers.get(action.id)
    if (!handler) {
      return { executed: false, reason: 'unregistered_action' }
    }
    await handler({ action, record })
    return { executed: true }
  }

  return {
    register,
    has: (actionId: string) => handlers.has(actionId),
    invoke,
    listRegisteredIds: () => [...handlers.keys()].sort(),
  }
}
