import { randomUUID } from 'node:crypto'
import type {
  DesktopShutdownStatus,
  EccBackgroundOperation,
  EccBackgroundOperationProjection,
  EccBackgroundWorkspaceCreation,
} from '@ecos-studio/shared'
import {
  boundedShutdownIssue,
  buildShutdownBlockers,
  emptyShutdownBlockers,
  hasShutdownBlockers,
  idleShutdownStatus,
  workspaceHandlesInShutdownScope,
  type ShutdownBlockerSummary,
  type ShutdownScope,
} from './shutdownBlockers'
import { electronLogger } from '../services/logger'
import { ShutdownAcceptedWork } from './shutdownAcceptedWork'

export function logShutdownFailure(error: unknown): void {
  electronLogger.warn('[shutdown] Shutdown request failed', error)
}

interface ShutdownCoordinatorOptions {
  approve(scope: ShutdownScope): void | Promise<void>
  cancelOperation(workspaceHandle: string, operationId: string): Promise<unknown>
  disconnectRunnerClients?(scope: ShutdownScope): void
  creationEntries?(): Promise<EccBackgroundWorkspaceCreation[]>
  currentOperationProjection?(): EccBackgroundOperationProjection
  forceTerminate(workspaceHandles?: readonly string[]): Promise<void>
  flushRuntimeState?(): Promise<void>
  listWindowIds(): number[]
  markCreationsUnfinished(windowIds?: ReadonlySet<number>): Promise<void>
  operationProjection():
    | EccBackgroundOperationProjection
    | Promise<EccBackgroundOperationProjection>
  promptForce(blockers: ShutdownBlockerSummary): Promise<'keep-waiting' | 'force'>
  promptInitial(blockers: ShutdownBlockerSummary): Promise<'wait' | 'cancel'>
  requestRendererCleanup(attemptId: string, windowIds: number[]): void
  waitForRuntimeIdle?(workspaceHandles?: readonly string[]): Promise<void>
  cleanupTimeoutMs?: number
  setTimeout?: typeof setTimeout
  clearTimeout?: typeof clearTimeout
}

interface Attempt {
  id: string
  forceEligible: boolean
  initialPromptOpen: boolean
  pendingCleanup: Set<number>
  scope: ShutdownScope
  state: DesktopShutdownStatus['state']
  blockers: ShutdownBlockerSummary
  issue?: string
  cleanupTimer?: ReturnType<typeof setTimeout>
  forceCleanupResolve?: () => void
}

export class ShutdownCoordinator {
  private attempt: Attempt | null = null
  private readonly acceptedWork = new ShutdownAcceptedWork()
  private readonly handleOwners = new Map<string, number>()
  private readonly listeners = new Set<(status: DesktopShutdownStatus) => void>()
  private forcePromptOpen = false
  private applicationApproved = false

  constructor(private readonly options: ShutdownCoordinatorOptions) {}

  trackWorkspaceHandle(windowId: number, workspaceHandle: string): void {
    this.handleOwners.set(workspaceHandle, windowId)
  }

  untrackWorkspaceHandle(workspaceHandle: string): void {
    this.handleOwners.delete(workspaceHandle)
  }

  beginAcceptedWork(windowId: number): () => void {
    return this.acceptedWork.begin(windowId, () => {
      void this.notifyBlockersChanged().catch(logShutdownFailure)
    })
  }

  windowClosed(windowId: number): void {
    const attempt = this.attempt
    if (attempt?.scope.kind === 'window' && attempt.scope.windowId === windowId) {
      this.clearCleanupTimer(attempt)
      this.attempt = null
      this.emit()
    } else if (
      attempt?.scope.kind === 'application' &&
      attempt.pendingCleanup.has(windowId)
    ) {
      void this.completeRendererCleanup(attempt.id, windowId, true).catch(
        logShutdownFailure,
      )
    }
  }

  isApplicationApproved(): boolean {
    return this.applicationApproved
  }

  isMutationBlocked(windowId: number): boolean {
    if (
      !this.attempt ||
      !['draining', 'force-eligible', 'cleaning-renderers', 'forcing', 'error'].includes(
        this.attempt.state,
      )
    )
      return false
    return (
      this.attempt.scope.kind === 'application' ||
      this.attempt.scope.windowId === windowId
    )
  }

  onStatusChanged(listener: (status: DesktopShutdownStatus) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  status(): DesktopShutdownStatus {
    const attempt = this.attempt
    const blockers = attempt?.blockers ?? emptyShutdownBlockers()
    return {
      activeFlows: blockers.activeFlows,
      attemptId: attempt?.id ?? null,
      finalizations: blockers.finalizations,
      forceEligible: attempt?.forceEligible ?? false,
      ...(attempt?.issue ? { issue: attempt.issue } : {}),
      pendingCommands: blockers.pendingCommands,
      pendingCreations: blockers.pendingCreations,
      scope: attempt?.scope.kind ?? null,
      snapshotFailures: blockers.snapshotFailures,
      state: attempt?.state ?? 'idle',
    }
  }

  statusForWindow(windowId: number): DesktopShutdownStatus {
    if (
      !this.attempt ||
      this.attempt.scope.kind === 'application' ||
      this.attempt.scope.windowId === windowId
    ) {
      return this.status()
    }
    return idleShutdownStatus()
  }

  scope(): ShutdownScope {
    return this.attempt?.scope ?? { kind: 'application' }
  }

  requestWindowClose(windowId: number): Promise<void> {
    return this.request({ kind: 'window', windowId })
  }

  requestApplicationQuit(): Promise<void> {
    return this.request({ kind: 'application' })
  }

  async notifyBlockersChanged(): Promise<void> {
    const attempt = this.attempt
    if (!attempt || !['draining', 'force-eligible', 'error'].includes(attempt.state))
      return
    const { state, scope } = attempt
    const blockers = await this.inspect(scope)
    if (this.attempt !== attempt || attempt.state !== state || attempt.scope !== scope)
      return
    attempt.blockers = blockers
    this.emit()
    if (!hasShutdownBlockers(blockers)) {
      await this.beginRendererCleanup()
    }
  }

  async completeRendererCleanup(
    attemptId: string,
    windowId: number,
    ok: boolean,
    issue?: string,
  ): Promise<void> {
    const attempt = this.attempt
    if (!attempt || attempt.id !== attemptId) return
    if (attempt.state === 'forcing') {
      if (!attempt.pendingCleanup.delete(windowId)) return
      if (!attempt.pendingCleanup.size) attempt.forceCleanupResolve?.()
      return
    }
    if (attempt.state !== 'cleaning-renderers') return
    if (!attempt.pendingCleanup.has(windowId)) return
    if (!ok) {
      this.fail(attempt, issue || 'Renderer cleanup failed.')
      return
    }
    attempt.pendingCleanup.delete(windowId)
    if (attempt.pendingCleanup.size > 0) return
    const { pendingCleanup, scope } = attempt
    const blockers = await this.inspect(scope)
    if (
      this.attempt !== attempt ||
      attempt.state !== 'cleaning-renderers' ||
      attempt.scope !== scope ||
      attempt.pendingCleanup !== pendingCleanup
    )
      return
    this.clearCleanupTimer(attempt)
    attempt.blockers = blockers
    if (hasShutdownBlockers(attempt.blockers)) {
      this.enterDraining()
      return
    }
    await this.approve()
  }

  async cancelShutdown(): Promise<void> {
    if (this.attempt?.state === 'forcing' || this.attempt?.state === 'approved') return
    if (this.attempt) this.clearCleanupTimer(this.attempt)
    this.attempt = null
    this.forcePromptOpen = false
    this.emit()
  }

  async reviewShutdownOptions(): Promise<void> {
    const attempt = this.attempt
    if (!attempt) return
    if (attempt.state === 'error') {
      const blockers = await this.inspect(attempt.scope)
      if (this.attempt !== attempt || attempt.state !== 'error') return
      attempt.blockers = blockers
      if (!hasShutdownBlockers(blockers)) {
        await this.beginRendererCleanup()
      } else {
        attempt.state = attempt.forceEligible ? 'force-eligible' : 'draining'
        attempt.issue = undefined
        this.emit()
      }
    }
    if (attempt.forceEligible) await this.showForcePrompt()
  }

  private async request(scope: ShutdownScope): Promise<void> {
    let attempt = this.attempt
    if (attempt) {
      if (scope.kind === 'application' && attempt.scope.kind === 'window') {
        attempt.scope = scope
        // Retire window-only replies before inspecting application-wide blockers.
        if (attempt.state === 'cleaning-renderers') {
          this.clearCleanupTimer(attempt)
          this.enterDraining()
          await this.notifyBlockersChanged()
          return
        }
        attempt.blockers = await this.inspect(scope)
        if (this.attempt !== attempt) return
        this.emit()
      }
      if (attempt.state === 'error') {
        await this.reviewShutdownOptions()
        return
      }
      if (attempt.forceEligible) {
        await this.showForcePrompt()
        return
      }
      if (attempt.state !== 'idle') return
    } else {
      attempt = {
        blockers: emptyShutdownBlockers(),
        forceEligible: false,
        id: randomUUID(),
        initialPromptOpen: false,
        pendingCleanup: new Set(),
        scope,
        state: 'idle',
      }
      this.attempt = attempt
    }
    await this.resolveInitialDecision(attempt)
  }

  private async resolveInitialDecision(attempt: Attempt): Promise<void> {
    const inspectedScope = attempt.scope
    const blockers = await this.inspect(inspectedScope)
    if (this.attempt !== attempt || attempt.state !== 'idle') return
    if (attempt.scope !== inspectedScope) {
      await this.resolveInitialDecision(attempt)
      return
    }
    attempt.blockers = blockers
    if (!hasShutdownBlockers(blockers)) {
      await this.beginRendererCleanup()
      return
    }
    if (attempt.initialPromptOpen) return
    attempt.initialPromptOpen = true
    try {
      if ((await this.options.promptInitial(blockers)) === 'cancel') {
        if (this.attempt === attempt) await this.cancelShutdown()
        return
      }
    } finally {
      attempt.initialPromptOpen = false
    }
    if (this.attempt !== attempt || attempt.state !== 'idle') return
    this.enterDraining()
  }

  private enterDraining(): void {
    if (!this.attempt) return
    this.attempt.forceEligible = true
    this.attempt.state = 'draining'
    this.attempt.issue = undefined
    this.emit()
  }

  private async showForcePrompt(): Promise<void> {
    const attempt = this.attempt
    if (!attempt?.forceEligible || this.forcePromptOpen) return
    this.forcePromptOpen = true
    try {
      const result = await this.options.promptForce(attempt.blockers)
      if (
        this.attempt !== attempt ||
        !attempt.forceEligible ||
        attempt.state === 'approved'
      )
        return
      if (result === 'force') await this.forceQuit()
    } catch (error) {
      if (this.attempt !== attempt || attempt.state !== 'forcing') throw error
      this.fail(attempt, error instanceof Error ? error.message : String(error))
    } finally {
      this.forcePromptOpen = false
    }
  }

  private async forceQuit(): Promise<void> {
    const attempt = this.attempt
    if (!attempt) return
    this.clearCleanupTimer(attempt)
    attempt.state = 'forcing'
    attempt.blockers = await this.inspect(attempt.scope)
    this.emit()
    // Recovery evidence is mandatory, unlike the bounded best-effort drain below.
    await this.options.markCreationsUnfinished(this.windowScope(attempt.scope))

    const projection =
      this.options.currentOperationProjection?.() ??
      (await this.options.operationProjection())
    const operations = this.operationsInScope(
      projection.operations,
      attempt.scope,
    ).filter(
      (operation) =>
        operation.interruptibility !== 'deferred' &&
        operation.interruptibility !== 'forbidden',
    )
    const windowIds = this.cleanupWindowIds(attempt.scope)
    attempt.pendingCleanup = new Set(windowIds)
    const rendererCleanup = new Promise<void>((resolve) => {
      attempt.forceCleanupResolve = resolve
      if (!windowIds.length) resolve()
    })
    this.options.requestRendererCleanup(attempt.id, windowIds)
    const workspaceHandles = workspaceHandlesInShutdownScope(
      this.handleOwners,
      attempt.scope,
    )
    const bestEffort = Promise.allSettled(
      operations.map((operation) =>
        this.options.cancelOperation(operation.workspaceHandle, operation.operationId),
      ),
    ).then(() =>
      Promise.allSettled([
        rendererCleanup,
        this.acceptedWork
          .wait(attempt.scope)
          .then(() => this.options.flushRuntimeState?.()),
        this.options.waitForRuntimeIdle?.(workspaceHandles),
      ]),
    )
    const schedule = this.options.setTimeout ?? setTimeout
    let deadline: ReturnType<typeof setTimeout> | null = null
    try {
      await Promise.race([
        bestEffort,
        new Promise<void>((resolve) => {
          deadline = schedule(resolve, 3_000)
        }),
      ])
    } finally {
      if (deadline) (this.options.clearTimeout ?? clearTimeout)(deadline)
    }
    await this.options.forceTerminate(workspaceHandles)
    await this.approve()
  }

  private cleanupWindowIds(scope: ShutdownScope): number[] {
    if (scope.kind === 'application') return this.options.listWindowIds()
    return scope.windowId === undefined ? [] : [scope.windowId]
  }

  private clearCleanupTimer(attempt: Attempt): void {
    if (attempt.cleanupTimer === undefined) return
    const clear = this.options.clearTimeout ?? clearTimeout
    clear(attempt.cleanupTimer)
    attempt.cleanupTimer = undefined
  }

  private fail(attempt: Attempt, issue: string): void {
    this.clearCleanupTimer(attempt)
    attempt.state = 'error'
    attempt.issue = boundedShutdownIssue(issue)
    this.emit()
  }

  private async beginRendererCleanup(): Promise<void> {
    const attempt = this.attempt
    if (!attempt) return
    this.clearCleanupTimer(attempt)
    attempt.issue = undefined
    const windowIds = this.cleanupWindowIds(attempt.scope)
    attempt.forceEligible = true
    attempt.state = 'cleaning-renderers'
    attempt.pendingCleanup = new Set(windowIds)
    this.emit()
    if (!windowIds.length) {
      await this.approve()
      return
    }
    const schedule = this.options.setTimeout ?? setTimeout
    attempt.cleanupTimer = schedule(() => {
      if (this.attempt === attempt && attempt.state === 'cleaning-renderers') {
        this.fail(attempt, 'Renderer cleanup timed out.')
      }
    }, this.options.cleanupTimeoutMs ?? 5_000)
    this.options.requestRendererCleanup(attempt.id, windowIds)
  }

  private async approve(): Promise<void> {
    const attempt = this.attempt
    if (!attempt || attempt.state === 'approved') return
    attempt.forceEligible = false
    attempt.state = 'approved'
    if (attempt.scope.kind === 'application') this.applicationApproved = true
    this.emit()
    this.options.disconnectRunnerClients?.(attempt.scope)
    await this.options.approve(attempt.scope)
  }

  private async inspect(scope: ShutdownScope): Promise<ShutdownBlockerSummary> {
    const projection = await this.options.operationProjection()
    const creations = (await this.options.creationEntries?.()) ?? projection.creations
    return buildShutdownBlockers({
      acceptedWorkByWindow: this.acceptedWork.counts,
      creations,
      handleOwners: this.handleOwners,
      projection,
      scope,
    })
  }

  private operationsInScope(
    operations: EccBackgroundOperation[],
    scope: ShutdownScope,
  ): EccBackgroundOperation[] {
    return operations.filter((operation) =>
      this.inScope(operation.workspaceHandle, scope),
    )
  }

  private inScope(workspaceHandle: string, scope: ShutdownScope): boolean {
    return (
      scope.kind === 'application' ||
      this.handleOwners.get(workspaceHandle) === scope.windowId
    )
  }

  private windowScope(scope: ShutdownScope): ReadonlySet<number> | undefined {
    return scope.kind === 'application' || scope.windowId === undefined
      ? undefined
      : new Set([scope.windowId])
  }

  private emit(): void {
    const status = this.status()
    for (const listener of this.listeners) listener(status)
  }
}
