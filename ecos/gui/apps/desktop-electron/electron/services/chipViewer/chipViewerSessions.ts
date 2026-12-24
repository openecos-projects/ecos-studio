import { eccFlowStepKey } from '@ecos-studio/shared'
import type {
  ChipViewerFocusTargetRequest,
  ChipViewerIpcMode,
  ChipViewerNotifyUpdatingRequest,
  ChipViewerOpenRequest,
  ChipViewerOpenResult,
  ChipViewerReloadSnapshotRequest,
  ChipViewerSnapshotPaths,
  ChipViewerTheme,
} from '@ecos-studio/shared'
import {
  ChipViewerProcessRegistry,
  CONNECTION_TIMEOUT_MS,
  type ViewerProcessOptions,
  type ViewerSession,
} from './chipViewerProcessRegistry'

const SNAPSHOT_TIMEOUT_MS = 60_000

interface Snapshot {
  paths: ChipViewerSnapshotPaths
  result: ChipViewerOpenResult
}

interface SessionOptions extends Omit<
  ViewerProcessOptions,
  'onRegistered' | 'onConnected'
> {
  isEditActive(workspacePath: string): boolean
  prepareEditReload(directory: string): Promise<(() => Promise<void>) | undefined>
  resolveSnapshot(
    workspacePath: string,
    step: string,
    fixedScope?: boolean,
  ): Promise<Snapshot>
  launch(
    request: ChipViewerOpenRequest,
    mode: ChipViewerIpcMode,
  ): Promise<ChipViewerOpenResult>
}

interface ActiveRun {
  request: ChipViewerNotifyUpdatingRequest
  phase: 'running' | 'refresh' | 'rollback'
  viewers: Map<ViewerSession, Promise<void> | null>
}

export class ChipViewerSessions {
  readonly processes: ChipViewerProcessRegistry
  private readonly activeRuns = new Map<string, ActiveRun>()
  private readonly pendingRefreshes = new WeakSet<ViewerSession>()
  private readonly waitingViews = new WeakSet<ViewerSession>()
  private readonly queues = new Map<string, Promise<unknown>>()
  private disposed = false

  constructor(private readonly options: SessionOptions) {
    this.processes = new ChipViewerProcessRegistry({
      ...options,
      onRegistered: (session) => this.joinActiveRun(session),
      onConnected: (session) => this.handleConnected(session),
    })
  }

  run<T>(workspacePath: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(workspacePath)
    const result = previous
      ? previous.catch(() => undefined).then(operation)
      : operation()
    this.queues.set(workspacePath, result)
    const clear = () => {
      if (this.queues.get(workspacePath) === result) this.queues.delete(workspacePath)
    }
    void result.then(clear, clear)
    return result
  }

  async open(
    request: ChipViewerOpenRequest,
    mode: ChipViewerIpcMode,
  ): Promise<ChipViewerOpenResult> {
    const { projectPath, step } = request
    if (this.disposed) throw new Error('Chip Viewer is shutting down.')
    if (mode === 'edit' && this.isRunning(projectPath))
      throw Object.assign(new Error('Workspace is running.'), {
        code: 'WORKSPACE_MUTATION_BUSY',
      })
    const session = this.processes.find(
      projectPath,
      mode,
      mode === 'edit' ? step : undefined,
    )
    if (!session) return this.options.launch(request, mode)

    await this.processes.waitForConnection(session)
    if (session.stale) throw new Error('The snapshot has expired. Reopen Chip Viewer.')
    if (session.state.snapshotEpoch === 0) await this.waitForAnalysis(session)
    if (mode === 'view') await this.switchSnapshot(session, step)
    await this.raise(session, request.theme)
    return { ...session.result, spawned: false }
  }

  async focusTarget(request: ChipViewerFocusTargetRequest): Promise<void> {
    const { workspacePath, step, kind, id, name, bbox, highlightNet, raiseWindow } =
      request
    const edit = this.processes.find(workspacePath, 'edit', step)
    if (edit) await this.processes.waitForConnection(edit)
    const session = edit ?? (await this.ensureView(workspacePath, step))
    if (
      session.state.snapshotEpoch === 0 ||
      kind === 'timing_path' ||
      kind === 'clock_tree' ||
      kind === 'drc' ||
      kind === 'antenna' ||
      kind === 'lvs' ||
      request.overlay
    )
      await this.waitForAnalysis(session)
    if (request.overlay && !session.capabilities?.includes('set_overlay') && !bbox)
      throw new Error('This Chip Viewer version does not support map overlays.')
    if (request.overlay && session.capabilities?.includes('set_overlay')) {
      await session.server.sendCommand(
        {
          type: 'set_overlay',
          kind: request.overlay,
          name: request.overlayName,
          enabled: true,
        },
        CONNECTION_TIMEOUT_MS,
      )
    }
    await session.server.sendCommand(
      {
        type: 'focus_target',
        layer: request.layer,
        kind,
        id,
        name,
        bbox,
        highlight_net: highlightNet,
        raise_window: raiseWindow ?? true,
      },
      CONNECTION_TIMEOUT_MS,
    )
  }

  async notifySnapshotUpdating(request: ChipViewerNotifyUpdatingRequest): Promise<void> {
    if (this.isRunning(request.workspacePath)) throw new Error('Workspace is running.')
    this.assertCanChangeLayout(request.workspacePath)
    const viewers = this.processes
      .forWorkspace(request.workspacePath)
      .filter((session) => session.server.connected)
    const notified = await Promise.allSettled(
      viewers.map((session) => this.notify(session, request)),
    )
    const failure = notified.find((result) => result.status === 'rejected')
    if (failure) {
      await this.rollback(viewers)
      throw failure.reason
    }
  }

  private async rollback(sessions: Iterable<ViewerSession>) {
    await Promise.allSettled(
      [...sessions].map(async (session) => {
        if (!session.server.connected) return
        try {
          await session.server.sendCommand({ type: 'clear_snapshot_updating' }, 1500)
          session.studioFreeze = false
          session.state.snapshotUpdating = false
          this.processes.publish(session.state)
        } catch {
          if (session.state.mode === 'edit') {
            session.stale = true
            session.server.close()
          }
        }
      }),
    )
  }

  private async notify(session: ViewerSession, request: ChipViewerNotifyUpdatingRequest) {
    session.studioFreeze = true
    await session.server.sendCommand(
      {
        type: 'notify_snapshot_updating',
        step: request.step,
        message: request.message,
      },
      1500,
    )
    if (
      session.state.mode === 'edit' &&
      (!session.server.connected ||
        !session.state.open ||
        session.state.dirty ||
        session.state.busy ||
        session.stale ||
        !session.state.snapshotUpdating)
    )
      throw new Error('Chip Viewer could not freeze editing.')
    if (session.server.connected) {
      session.state.snapshotUpdating = true
      this.processes.publish(session.state)
    }
  }

  async reloadSnapshot(request: ChipViewerReloadSnapshotRequest): Promise<void> {
    if (this.isRunning(request.workspacePath)) throw new Error('Workspace is running.')
    this.assertCanChangeLayout(request.workspacePath)
    const sessions = this.processes
      .forWorkspace(request.workspacePath)
      .filter((session) => session.server.connected)
    const { step } = request
    const matches = sessions.filter(
      (session) => !step || eccFlowStepKey(session.state.step) === eccFlowStepKey(step),
    )
    const target = matches.length
      ? undefined
      : sessions.find((s) => s.state.mode === 'view')
    // A workspace notification freezes every peer, even when the caller
    // subsequently requests just one step. Drain all reloads before leaving
    // the workspace queue, including when a sibling fails first.
    const results = await Promise.allSettled(
      sessions.map(async (session) => {
        if (step && session === target) await this.reload(session, step)
        else if (
          matches.includes(session) ||
          session.studioFreeze ||
          session.state.snapshotUpdating
        )
          await this.reload(session, session.state.step)
      }),
    )
    const failure = results.find((result) => result.status === 'rejected')
    if (failure) throw failure.reason
  }

  private assertCanChangeLayout(workspacePath: string): void {
    if (this.options.isEditActive(workspacePath))
      throw new Error('Save or discard Chip Viewer edits before changing layouts.')
  }

  isRunning(workspacePath: string): boolean {
    return this.activeRuns.has(workspacePath)
  }

  beginRun(
    request: ChipViewerNotifyUpdatingRequest,
    guard: () => void,
  ): Promise<() => Promise<void>> {
    const { workspacePath } = request
    return this.run(workspacePath, async () => {
      guard()
      const active: ActiveRun = {
        request,
        phase: 'running',
        viewers: new Map(),
      }
      this.activeRuns.set(workspacePath, active)
      for (const session of this.processes.forWorkspace(workspacePath))
        this.joinActiveRun(session)
      const notifications = await Promise.allSettled(active.viewers.values())
      if (
        notifications.some((entry) => entry.status === 'rejected') ||
        this.disposed ||
        this.options.isEditActive(workspacePath)
      ) {
        // The guard excludes launching editors, but a read-only peer may
        // have joined while the editor was acknowledging the freeze.
        active.phase = 'rollback'
        const notified = [...active.viewers].filter(([, promise]) => promise)
        await Promise.allSettled(notified.map(([, promise]) => promise))
        await this.rollback(notified.map(([session]) => session))
        this.activeRuns.delete(workspacePath)
        // A failed freeze must not consume a previous run's pending refresh.
        for (const session of active.viewers.keys())
          if (session.server.connected && this.pendingRefreshes.has(session))
            this.handleConnected(session)
        throw Object.assign(new Error('Chip Viewer could not freeze editing.'), {
          code: 'CHIP_VIEWER_EDIT_ACTIVE',
        })
      }
      return () =>
        this.run(workspacePath, async () => {
          if (this.activeRuns.get(workspacePath) !== active) return
          active.phase = 'refresh'
          try {
            await Promise.allSettled(
              [...active.viewers].map(async ([session, notified]) => {
                if (notified) await notified
                if (this.deferUnreadyView(session)) {
                  this.pendingRefreshes.add(session)
                  return
                }
                if (session.server.connected)
                  await this.reload(session, session.state.step, undefined, true)
                else if (session.state.mode === 'edit') {
                  // A detached editor still owns a file bridge. Its snapshot
                  // was never refreshed after the workspace changed.
                  session.stale = true
                } else if (session.status === 'launching')
                  this.pendingRefreshes.add(session)
              }),
            )
          } finally {
            this.activeRuns.delete(workspacePath)
          }
        })
    })
  }

  // A read-only peer cannot mutate the workspace. Wait for its first
  // usable frame outside the queue so it cannot delay the editor barrier.
  private deferUnreadyView(session: ViewerSession): boolean {
    const { state, server, stateListeners } = session
    if (
      state.mode !== 'view' ||
      !server.connected ||
      (state.snapshotEpoch > 0 && !state.busy)
    )
      return false
    if (this.waitingViews.has(session)) return true
    this.waitingViews.add(session)
    const onState = () => {
      const connected = !this.disposed && state.open && server.connected
      if (connected && (!state.snapshotEpoch || state.busy)) return
      stateListeners.delete(onState)
      this.waitingViews.delete(session)
      if (connected) this.handleConnected(session)
      else this.pendingRefreshes.delete(session)
    }
    stateListeners.add(onState)
    return true
  }

  private joinActiveRun(session: ViewerSession): void {
    const { workspacePath } = session
    const active = this.activeRuns.get(workspacePath)
    if (!active || active.phase !== 'running') return
    if (this.deferUnreadyView(session)) {
      if (!active.viewers.has(session)) active.viewers.set(session, null)
      return
    }
    if (session.server.connected) {
      if (active.viewers.get(session)) return
      // Include the viewer in the refresh even if its notification times out.
      active.viewers.set(
        session,
        session.state.mode === 'edit'
          ? this.notify(session, active.request)
          : this.notify(session, active.request).catch(() => undefined),
      )
      return
    }
    if (session.status === 'launching' && !active.viewers.has(session)) {
      active.viewers.set(session, null)
    }
  }

  private handleConnected(session: ViewerSession): void {
    const active = this.activeRuns.get(session.workspacePath)
    // A late handshake can arrive after release captured the viewer list.
    // Queue its refresh behind the run instead of freezing the peer again.
    if (active?.phase === 'refresh') this.pendingRefreshes.add(session)
    else if (active?.phase === 'running') {
      this.joinActiveRun(session)
      return
    }
    if (!this.pendingRefreshes.has(session) || this.deferUnreadyView(session)) return
    void this.run(session.workspacePath, async () => {
      if (
        this.disposed ||
        !session.server.connected ||
        this.activeRuns.has(session.workspacePath) ||
        !this.pendingRefreshes.has(session) ||
        this.deferUnreadyView(session)
      )
        return
      this.pendingRefreshes.delete(session)
      await this.reload(session, session.state.step, undefined, true).catch(
        () => undefined,
      )
    })
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.processes.close()
    await Promise.allSettled(this.queues.values())
  }

  private waitForAnalysis(session: ViewerSession): Promise<void> {
    return new Promise((resolve, reject) => {
      const settle = (error?: Error) => {
        clearTimeout(timer)
        session.stateListeners.delete(onState)
        if (error) reject(error)
        else resolve()
      }
      const onState = () => {
        if (!session.server.connected) settle(new Error('Chip Viewer IPC disconnected.'))
        else if (session.state.snapshotEpoch > 0 && !session.state.busy) settle()
      }
      const timer = setTimeout(
        () => settle(new Error('Chip Viewer analysis is still loading.')),
        SNAPSHOT_TIMEOUT_MS,
      )
      session.stateListeners.add(onState)
      onState()
    })
  }

  private async ensureView(workspacePath: string, step: string): Promise<ViewerSession> {
    const mode = 'view'
    const existing = this.processes.find(workspacePath, mode)
    if (existing) {
      await this.processes.waitForConnection(existing)
      await this.switchSnapshot(existing, step)
      return existing
    }
    await this.options.launch(
      {
        projectPath: workspacePath,
        step,
        editDomain: 'none',
      },
      mode,
    )
    const launched = this.processes.find(workspacePath, mode)
    if (!launched)
      throw new Error('Chip Viewer exited before it could receive the target.')
    await this.processes.waitForConnection(launched)
    return launched
  }

  private async reload(
    session: ViewerSession,
    step: string,
    resolved?: Snapshot,
    fixedScope = false,
  ): Promise<void> {
    const previousStep = session.state.step
    const changedStep = previousStep !== step
    let previousSelection: ViewerSession['selection']
    try {
      // The authenticated hello may arrive before the first drawable frame.
      // Rust cannot service a reload until the initial snapshot is installed.
      if (
        session.state.mode === 'view' &&
        (!session.state.snapshotEpoch || session.state.busy)
      )
        await this.waitForAnalysis(session)
      const snapshot =
        resolved ??
        (await this.options.resolveSnapshot(session.workspacePath, step, fixedScope))
      if (
        session.state.mode === 'edit' &&
        (changedStep || snapshot.paths.manifest !== session.result.geometryManifestPath)
      )
        throw new Error('Reopen the editor to change the ECCDB snapshot.')
      const paths = snapshot.paths
      const confirmReload = session.result.editCommandDirectory
        ? await this.options.prepareEditReload(session.result.editCommandDirectory)
        : undefined
      const epoch = session.state.snapshotEpoch
      if (changedStep && !session.capabilities?.includes('switch_step'))
        throw new Error('This viewer does not support switching steps.')
      if (changedStep) {
        previousSelection = session.selection
        session.selection = undefined
        session.switchingStep = { step, previousEpoch: session.state.snapshotEpoch }
      }
      const command: import('@ecos-studio/shared').ChipViewerCommand = changedStep
        ? {
            type: 'switch_step',
            step,
            manifest_path: snapshot.result.geometryManifestPath,
            sidecars: paths,
          }
        : { type: 'reload_snapshot', ...paths }
      await session.server.sendCommand(command, SNAPSHOT_TIMEOUT_MS)
      this.pendingRefreshes.delete(session)
      // Even a direct reload may have replaced the editable database. Keep
      // publication blocked if the acknowledged snapshot cannot be verified.
      if (confirmReload) session.studioFreeze = true
      if (session.state.snapshotEpoch <= epoch)
        throw new Error('Chip Viewer did not load the requested snapshot.')
      if (confirmReload) await confirmReload()
      session.studioFreeze = false
      if (changedStep && session.state.open) {
        this.processes.publishClosed(session.state)
      }
      session.state.step = step
      if (session.state.mode === 'view') session.result = snapshot.result
    } catch (error) {
      if (
        (fixedScope || session.studioFreeze || session.state.snapshotUpdating) &&
        session.state.mode === 'edit'
      ) {
        // Keep an editor frozen if its backing artifact was invalidated.
        session.stale = true
        session.server.close()
      } else if (fixedScope || session.studioFreeze || session.state.snapshotUpdating) {
        session.studioFreeze = false
        await session.server
          .sendCommand({ type: 'clear_snapshot_updating' }, CONNECTION_TIMEOUT_MS)
          .catch(() => undefined)
      }
      if (session.switchingStep && session.state.open)
        session.selection = previousSelection
      throw error
    } finally {
      session.switchingStep = undefined
      session.state.snapshotUpdating = Boolean(session.stale)
      if (session.state.open) {
        this.processes.publish(session.state)
        if (changedStep) this.processes.publishSelection(session)
      }
    }
  }

  private async switchSnapshot(session: ViewerSession, step: string): Promise<void> {
    const changedStep = step !== session.state.step
    if (!changedStep) return
    if (this.isRunning(session.workspacePath)) throw new Error('Workspace is running.')
    this.assertCanChangeLayout(session.workspacePath)
    const snapshot = await this.options.resolveSnapshot(session.workspacePath, step)
    await this.reload(session, step, snapshot)
  }

  private async raise(session: ViewerSession, theme?: ChipViewerTheme): Promise<void> {
    if (theme && theme !== session.state.theme) {
      session.desiredTheme = theme
      await session.server.sendCommand(
        { type: 'set_theme', theme },
        CONNECTION_TIMEOUT_MS,
      )
    }
    await session.server.sendCommand({ type: 'raise_window' }, CONNECTION_TIMEOUT_MS)
  }
}
