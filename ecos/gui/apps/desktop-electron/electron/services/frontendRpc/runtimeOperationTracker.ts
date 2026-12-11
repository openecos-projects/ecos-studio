import type { EccRuntimeOperation } from '@ecos-studio/shared'

interface OperationWaiter {
  reject(reason: unknown): void
  resolve(operation: EccRuntimeOperation): void
}

const terminalStates = new Set(['succeeded', 'failed', 'cancelled', 'interrupted'])
const activeStates = new Set(['queued', 'running'])

/**
 * Keeps the snapshot-derived operation state separate from RPC session
 * ownership. Snapshots and `operation.status` polls may repeat an outcome, so
 * terminal state and waiters are both idempotent.
 */
export class RuntimeOperationTracker {
  private readonly active = new Map<string, EccRuntimeOperation>()
  private readonly terminalOperations = new Map<string, EccRuntimeOperation>()
  private readonly waiters = new Map<string, OperationWaiter[]>()

  hasActiveOperations(): boolean {
    return this.active.size > 0
  }

  firstActiveOperationId(): string | null {
    return this.active.keys().next().value ?? null
  }

  activeOperations(): EccRuntimeOperation[] {
    return [...this.active.values()]
  }

  recentOutcomes(limit = 64): EccRuntimeOperation[] {
    return [...this.terminalOperations.values()].slice(-limit)
  }

  knowsOperation(operationId: string): boolean {
    return this.active.has(operationId) || this.terminalOperations.has(operationId)
  }

  interruptActiveOperations(
    message = 'ECC sidecar exited before the operation completed.',
  ): EccRuntimeOperation[] {
    const interrupted = [...this.active.values()].map((operation) => ({
      ...operation,
      error: { code: 'interrupted', message },
      state: 'interrupted' as const,
      updatedAt: Date.now(),
    }))
    this.active.clear()
    for (const operation of interrupted) {
      this.terminalOperations.set(operation.operationId, operation)
      this.resolveWaiters(operation.operationId, operation)
    }
    this.trimOutcomes()
    return interrupted
  }

  reconcile(operation: EccRuntimeOperation): boolean {
    if (terminalStates.has(operation.state)) {
      const alreadyTerminal = this.terminalOperations.has(operation.operationId)
      if (alreadyTerminal) return false
      this.active.delete(operation.operationId)
      this.terminalOperations.set(operation.operationId, operation)
      this.trimOutcomes()
      this.resolveWaiters(operation.operationId, operation)
      return true
    }
    if (
      activeStates.has(operation.state) &&
      !this.terminalOperations.has(operation.operationId)
    ) {
      this.active.set(operation.operationId, operation)
    }
    return false
  }

  waitFor(operationId: string): Promise<EccRuntimeOperation> {
    const completed = this.terminalOperations.get(operationId)
    if (completed) return Promise.resolve(completed)

    return new Promise<EccRuntimeOperation>((resolve, reject) => {
      const waiters = this.waiters.get(operationId) ?? []
      waiters.push({ reject, resolve })
      this.waiters.set(operationId, waiters)

      // A notification can arrive between the lookup and waiter registration.
      const terminal = this.terminalOperations.get(operationId)
      if (terminal) this.resolveWaiters(operationId, terminal)
    })
  }

  rejectAll(reason: Error): void {
    for (const waiters of this.waiters.values()) {
      for (const waiter of waiters) waiter.reject(reason)
    }
    this.waiters.clear()
    this.active.clear()
  }

  reset(reason: Error): void {
    this.rejectAll(reason)
    this.terminalOperations.clear()
  }

  resetForClientReplacement(reason: Error): void {
    this.rejectAll(reason)
  }

  private resolveWaiters(operationId: string, operation: EccRuntimeOperation): void {
    const waiters = this.waiters.get(operationId)
    if (!waiters) return
    this.waiters.delete(operationId)
    for (const waiter of waiters) waiter.resolve(operation)
  }

  private trimOutcomes(): void {
    while (this.terminalOperations.size > 512) {
      const oldestOperationId = this.terminalOperations.keys().next().value!
      this.terminalOperations.delete(oldestOperationId)
    }
  }
}
