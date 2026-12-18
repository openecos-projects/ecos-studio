import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'

export interface DesktopOperationContext {
  readonly windowId: number | null
  readonly requestId: string
  readonly channel: string | null
  readonly startedAt: number
}

const operationContextStorage = new AsyncLocalStorage<DesktopOperationContext>()

export function runWithDesktopOperationContext<T>(
  context: {
    windowId?: number | null
    requestId?: string
    channel?: string | null
    startedAt?: number
  },
  fn: () => T,
): T {
  const parent = operationContextStorage.getStore()
  const resolved: DesktopOperationContext = {
    windowId:
      context.windowId !== undefined ? context.windowId : (parent?.windowId ?? null),
    requestId: context.requestId ?? parent?.requestId ?? randomUUID(),
    channel: context.channel !== undefined ? context.channel : (parent?.channel ?? null),
    startedAt: context.startedAt ?? Date.now(),
  }
  return operationContextStorage.run(resolved, fn)
}

export function getDesktopOperationContext(): DesktopOperationContext | null {
  return operationContextStorage.getStore() ?? null
}

export function runWithWindowScope<T>(windowId: number, fn: () => T): T {
  return runWithDesktopOperationContext({ windowId }, fn)
}

export function getWindowScopeId(): number | null {
  const ctx = operationContextStorage.getStore()
  return typeof ctx?.windowId === 'number' ? ctx.windowId : null
}

export function requireWindowScopeId(): number {
  const windowId = getWindowScopeId()
  if (windowId === null) {
    throw new Error('Window scope is not active')
  }
  return windowId
}
