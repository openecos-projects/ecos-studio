import { basename } from 'node:path'
import { eccFlowStepKey } from '@ecos-studio/shared'
import type {
  ChipViewerCompareLayoutRequest,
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

import { resolveChipViewerEditDomain } from './chipViewerEditDomain'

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
  onSnapshotReloaded?(
    workspacePath: string,
    step: string,
    editCommandDirectory?: string,
  ): Promise<void>
  sameManifest(first: string, second: string): Promise<boolean>
  resolveSnapshot(
    workspacePath: string,
    step: string,
    fixedScope?: boolean,
  ): Promise<Snapshot>
  resolveBaseline(
    workspacePath: string,
    step?: string,
    manifest?: string,
  ): Promise<string>
  launch(
    request: ChipViewerOpenRequest,
    mode: ChipViewerIpcMode,
    baseline?: string,
    fixedScope?: boolean,
  ): Promise<ChipViewerOpenResult>
}

export class ChipViewerSessions {
  readonly processes: ChipViewerProcessRegistry
  private readonly activeRuns = new Map<
    string,
    {
      count: number
      request: ChipViewerNotifyUpdatingRequest
      viewers: Map<ViewerSession, Promise<void> | null>
    }
  >()
  private readonly pendingRefreshes = new WeakSet<ViewerSession>()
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
    const { projectPath, step, compareManifest, compareStep } = request
    if (this.disposed) throw new Error('Chip Viewer is shutting down.')
    if (compareManifest !== undefined || compareStep !== undefined)
      this.assertCanChangeLayout(projectPath)
    const baseline =
      compareManifest !== undefined || compareStep !== undefined
        ? await this.options.resolveBaseline(projectPath, compareStep, compareManifest)
        : undefined
    const session = this.processes.find(
      projectPath,
      mode,
      mode === 'edit' ? step : undefined,
    )
    if (!session) return this.options.launch(request, mode, baseline)

    await this.processes.waitForConnection(session)
    if (mode === 'view' || baseline) await this.switchSnapshot(session, step, baseline)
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
    await Promise.all(
      this.processes
        .forWorkspace(request.workspacePath)
        .filter((session) => session.server.connected)
        .map((session) => this.notify(session, request)),
    )
  }

  private async notify(session: ViewerSession, request: ChipViewerNotifyUpdatingRequest) {
    await session.server.sendCommand(
      {
        type: 'notify_snapshot_updating',
        step: request.step,
        message: request.message,
      },
      1500,
    )
    if (session.server.connected) {
      session.state.snapshotUpdating = true
      this.processes.publish(session.state)
    }
  }

  async reloadSnapshot(request: ChipViewerReloadSnapshotRequest): Promise<void> {
    this.assertCanChangeLayout(request.workspacePath)
    const sessions = this.processes
      .forWorkspace(request.workspacePath)
      .filter((session) => session.server.connected)
    const { step } = request
    if (!step) {
      await Promise.all(
        sessions.map((session) => this.reload(session, session.state.step)),
      )
      return
    }
    const match = sessions.find(
      (session) => eccFlowStepKey(session.state.step) === eccFlowStepKey(step),
    )
    if (match) await this.reload(match, match.state.step)
    else {
      const session = sessions.find((entry) => entry.state.mode === 'view') ?? sessions[0]
      if (session) await this.switchSnapshot(session, step)
    }
  }

  private assertCanChangeLayout(workspacePath: string): void {
    if (this.options.isEditActive(workspacePath))
      throw new Error('Save or discard Chip Viewer edits before changing layouts.')
  }

  private modeForStep(step: string): ChipViewerIpcMode {
    return resolveChipViewerEditDomain(step, 'view') === 'none' ? 'view' : 'edit'
  }

  async compareLayout(request: ChipViewerCompareLayoutRequest): Promise<void> {
    const { workspacePath, step, baselineStep, baselineManifest } = request
    this.assertCanChangeLayout(workspacePath)
    const baseline = await this.options.resolveBaseline(
      workspacePath,
      baselineStep,
      baselineManifest,
    )
    await this.compareSavedLayout(workspacePath, step, baseline)
  }

  async compareSavedLayout(
    workspacePath: string,
    step: string,
    baseline: string,
    fixedScope = false,
  ): Promise<void> {
    this.assertCanChangeLayout(workspacePath)
    const mode = fixedScope ? 'view' : this.modeForStep(step)
    const session = this.processes.find(
      workspacePath,
      mode,
      mode === 'edit' ? step : undefined,
    )
    if (!session) {
      await this.options.launch(
        {
          projectPath: workspacePath,
          step,
          editDomain: fixedScope ? 'none' : resolveChipViewerEditDomain(step, mode),
        },
        mode,
        baseline,
        fixedScope,
      )
      return
    }
    await this.processes.waitForConnection(session)
    await this.switchSnapshot(session, step, baseline, fixedScope)
    await this.raise(session)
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
      const active = this.activeRuns.get(workspacePath) ?? {
        count: 0,
        request,
        viewers: new Map<ViewerSession, Promise<void> | null>(),
      }
      this.activeRuns.set(workspacePath, active)
      active.count++
      for (const session of this.processes.forWorkspace(workspacePath))
        this.joinActiveRun(session)
      await Promise.all(
        [...active.viewers.values()].filter((p): p is Promise<void> => p !== null),
      )
      return () =>
        this.run(workspacePath, async () => {
          if (--active.count > 0) return
          this.activeRuns.delete(workspacePath)
          await Promise.allSettled(
            [...active.viewers].map(async ([session, notified]) => {
              if (notified) await notified
              if (session.server.connected)
                await this.reload(session, session.state.step, undefined, true)
              else if (session.status === 'launching') this.pendingRefreshes.add(session)
            }),
          )
        })
    })
  }

  private joinActiveRun(session: ViewerSession): void {
    const { workspacePath } = session
    const active = this.activeRuns.get(workspacePath)
    if (!active) return
    if (session.server.connected) {
      if (active.viewers.get(session)) return
      this.pendingRefreshes.delete(session)
      // Include the viewer in the refresh even if its notification times out.
      active.viewers.set(
        session,
        this.notify(session, active.request).catch(() => undefined),
      )
      return
    }
    if (session.status === 'launching' && !active.viewers.has(session)) {
      active.viewers.set(session, null)
    }
  }

  private handleConnected(session: ViewerSession): void {
    if (this.activeRuns.has(session.workspacePath)) {
      this.joinActiveRun(session)
      return
    }
    if (!this.pendingRefreshes.has(session)) return
    void this.run(session.workspacePath, async () => {
      if (
        this.disposed ||
        !session.server.connected ||
        this.activeRuns.has(session.workspacePath) ||
        !this.pendingRefreshes.delete(session)
      )
        return
      await this.reload(session, session.state.step, undefined, true).catch(
        () => undefined,
      )
    })
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.processes.close()
    // A reload can already be using temporary sidecars when the connection closes.
    await Promise.allSettled(this.queues.values())
    await this.processes.disposeSidecars()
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
    const mode = this.modeForStep(step)
    const existing = this.processes.find(
      workspacePath,
      mode,
      mode === 'edit' ? step : undefined,
    )
    if (existing) {
      await this.processes.waitForConnection(existing)
      await this.switchSnapshot(existing, step)
      return existing
    }
    await this.options.launch(
      {
        projectPath: workspacePath,
        step,
        editDomain: resolveChipViewerEditDomain(step, mode),
      },
      mode,
    )
    const launched = this.processes.find(
      workspacePath,
      mode,
      mode === 'edit' ? step : undefined,
    )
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
      const snapshot =
        resolved ??
        (await this.options.resolveSnapshot(session.workspacePath, step, fixedScope))
      const paths = await session.sidecars.forReload(snapshot.paths)
      if (changedStep) {
        previousSelection = session.selection
        session.selection = undefined
        session.switchingStep = { step, previousEpoch: session.state.snapshotEpoch }
      }
      const launchStep = eccFlowStepKey(step) === eccFlowStepKey(session.launchStep)
      const domain =
        session.state.mode === 'edit' ? resolveChipViewerEditDomain(step, 'edit') : 'none'
      const editDomain = domain === 'macro' && !launchStep ? 'none' : domain
      const command: import('@ecos-studio/shared').ChipViewerCommand =
        changedStep && session.capabilities?.includes('switch_step') && paths.manifest
          ? {
              type: 'switch_step',
              ...(session.state.mode === 'edit' ? { edit_domain: editDomain } : {}),
              step: basename(snapshot.result.workspaceStepDirectory),
              manifest_path: paths.manifest,
              sidecars: paths,
            }
          : { type: 'reload_snapshot', ...paths }
      try {
        await session.server.sendCommand(command, SNAPSHOT_TIMEOUT_MS)
      } catch (error) {
        // A run can publish a new step after the native catalog was discovered.
        if (
          command.type !== 'switch_step' ||
          !(error instanceof Error) ||
          !error.message.includes('outside the workspace catalog')
        )
          throw error
        await session.server.sendCommand(
          { type: 'reload_snapshot', ...paths },
          SNAPSHOT_TIMEOUT_MS,
        )
      }
      this.pendingRefreshes.delete(session)
      session.sidecars.commit(paths)
      if (changedStep && session.state.open) {
        this.processes.publishClosed(session.state)
      }
      session.state.step = step
      session.result = {
        ...snapshot.result,
        ...(session.state.mode === 'edit' && {
          editCommandDirectory: session.launchResult.editCommandDirectory,
          editResultDirectory: session.launchResult.editResultDirectory,
          ...(launchStep && { macroStaging: session.launchResult.macroStaging }),
        }),
      }
      if (changedStep) session.state.editDomain = editDomain
      session.needsSnapshotResolution = false
      if (session.state.mode === 'edit')
        await this.options.onSnapshotReloaded?.(
          session.workspacePath,
          step,
          session.launchResult.editCommandDirectory,
        )
    } catch (error) {
      if (fixedScope || session.state.snapshotUpdating) {
        await session.server
          .sendCommand({ type: 'clear_snapshot_updating' }, CONNECTION_TIMEOUT_MS)
          .catch(() => undefined)
      }
      if (session.switchingStep && session.state.open)
        session.selection = previousSelection
      throw error
    } finally {
      session.switchingStep = undefined
      session.state.snapshotUpdating = false
      if (session.state.open) {
        this.processes.publish(session.state)
        if (changedStep) this.processes.publishSelection(session)
      }
    }
  }

  private async switchSnapshot(
    session: ViewerSession,
    step: string,
    baseline?: string,
    fixedScope = false,
  ): Promise<void> {
    if (step !== session.state.step || baseline)
      this.assertCanChangeLayout(session.workspacePath)
    const snapshot =
      step !== session.state.step || session.needsSnapshotResolution
        ? await this.options.resolveSnapshot(session.workspacePath, step, fixedScope)
        : undefined
    const target =
      snapshot?.result.geometryManifestPath ?? session.result.geometryManifestPath
    if (baseline && (await this.options.sameManifest(baseline, target)))
      throw new Error('Choose a different layout as the comparison baseline.')
    if (
      snapshot &&
      session.compareManifest &&
      (await this.options.sameManifest(session.compareManifest, target))
    )
      await this.setCompare(session, null)
    if (snapshot) await this.reload(session, step, snapshot)
    if (baseline && baseline !== session.compareManifest)
      await this.setCompare(session, baseline)
  }

  private async setCompare(
    session: ViewerSession,
    manifest: string | null,
  ): Promise<void> {
    await session.server.sendCommand(
      { type: 'set_compare_manifest', manifest },
      SNAPSHOT_TIMEOUT_MS,
    )
    session.compareManifest = manifest ?? undefined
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
