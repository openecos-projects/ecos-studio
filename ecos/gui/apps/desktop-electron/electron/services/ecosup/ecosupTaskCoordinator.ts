import { randomUUID } from 'node:crypto'
import type {
  EcosupComponentProgress,
  EcosupPlan,
  EcosupSelection,
  EcosupTask,
  EcosupTaskOperation,
  EcosupTaskOrigin,
  EcosupTaskPhase,
  EcosupTaskResult,
} from '@ecos-studio/shared'
import type { EngineEvent } from './ecosupClient'

const phases = new Map<string, EcosupTaskPhase>([
  ['verify', 'verifying'],
  ['extract', 'extracting'],
  ['materialize', 'materializing'],
  ['self_check', 'self_check'],
  ['probe', 'self_check'],
  ['activate', 'activating'],
])

export function planFromEvent(
  event: Extract<EngineEvent, { event: 'plan' }>,
  selection: EcosupSelection,
): EcosupPlan {
  return {
    planId: randomUUID(),
    selection,
    snapshotDigest: event.snapshot_digest,
    components: event.components ?? [],
    downloadBytes: event.download_bytes,
    reusedBytes: event.reused_bytes,
    availableDiskBytes: event.available_disk_bytes,
    requiredDiskBytes: event.required_disk_bytes,
    cacheAvailableBytes: event.cache_available_bytes,
    diskOk:
      event.disk_ok !== false && event.available_disk_bytes >= event.required_disk_bytes,
  }
}

// Replace snapshots instead of mutating previously published IPC state.
export class EcosupTaskCoordinator {
  revision = 0
  activeTask?: EcosupTask
  lastResult?: EcosupTaskResult
  private controller?: AbortController
  constructor(private readonly publish: () => void) {}

  changed() {
    this.revision++
    if (this.activeTask) this.activeTask = { ...this.activeTask, revision: this.revision }
    this.publish()
  }

  start(operation: EcosupTaskOperation, origin: EcosupTaskOrigin) {
    if (this.activeTask) throw new Error('ecosup is busy')
    this.controller = new AbortController()
    this.activeTask = {
      taskId: randomUUID(),
      revision: this.revision,
      operation,
      origin,
      phase: 'resolving',
      components: {},
      downloadedBytes: 0,
      totalBytes: 0,
      cancellable: true,
    }
    this.changed()
    return this.controller.signal
  }

  private patch(changes: Partial<EcosupTask>) {
    if (!this.activeTask) return
    this.activeTask = { ...this.activeTask, ...changes }
    this.changed()
  }

  cancel(taskId?: string) {
    const task = this.activeTask
    if (!task?.cancellable || (taskId !== undefined && taskId !== task.taskId)) return
    this.patch({ phase: 'cancelling', cancellable: false })
    this.controller?.abort()
  }

  binding() {
    this.patch({ phase: 'binding', cancellable: false })
  }

  finish(
    result: Pick<
      EcosupTaskResult,
      | 'outcome'
      | 'message'
      | 'code'
      | 'previousActivePreserved'
      | 'previousActiveState'
      | 'taxonomyCode'
    >,
  ) {
    if (!this.activeTask) return
    const { operation, taskId } = this.activeTask
    this.lastResult = {
      taskId,
      operation,
      ...result,
      completedAt: new Date().toISOString(),
    }
    this.activeTask = undefined
    this.controller = undefined
    this.changed()
  }

  currentPlan() {
    return this.activeTask?.plan
  }

  plan(plan: EcosupPlan) {
    if (!this.activeTask?.cancellable) return
    const components: EcosupTask['components'] = Object.fromEntries(
      plan.components.map(({ id, action, bytes }) => [
        id,
        {
          id,
          action,
          totalBytes: bytes,
          downloadedBytes: 0,
          status: action === 'reuse' ? 'reused' : 'pending',
        },
      ]),
    )
    const totalBytes = plan.components.length
      ? plan.components.reduce(
          (sum, c) => sum + (c.action === 'download' ? c.bytes : 0),
          0,
        )
      : plan.downloadBytes
    this.patch({
      plan,
      components,
      totalBytes,
      downloadedBytes: 0,
      currentComponent: undefined,
      mirrorId: undefined,
      speedBps: undefined,
    })
  }

  progress(event: EngineEvent) {
    const task = this.activeTask
    if (
      !task ||
      task.phase === 'cancelling' ||
      task.phase === 'binding' ||
      task.phase === 'activating' ||
      !('component_id' in event)
    )
      return
    const id = event.component_id
    const components = { ...task.components }
    const component: EcosupComponentProgress = Object.hasOwn(components, id)
      ? { ...components[id]! }
      : { id, action: 'download', status: 'pending', downloadedBytes: 0, totalBytes: 0 }
    let phase: EcosupTaskPhase
    if (event.event === 'stage') {
      phase = phases.get(event.phase) ?? task.phase
      if (phase === 'verifying' || phase === 'extracting') {
        component.status = phase
        if (component.action === 'download')
          component.downloadedBytes = component.totalBytes
      }
    } else {
      phase = 'downloading'
      component.status = 'downloading'
      if (event.event === 'download_progress') {
        component.downloadedBytes = Math.min(event.downloaded_bytes, event.total_bytes)
        component.totalBytes = event.total_bytes
        component.speedBps = event.speed_bps
        component.mirrorId = event.mirror_id
      } else {
        component.downloadedBytes = 0
        component.speedBps = 0
        component.mirrorId = event.to_mirror
      }
    }
    if (task.currentComponent && task.currentComponent !== id) {
      const prior = components[task.currentComponent]
      if (prior?.status === 'extracting')
        components[prior.id] = { ...prior, status: 'done' }
    }
    const next = { ...components, [id]: component }
    let downloadedBytes = 0,
      totalBytes = 0
    for (const item of Object.values(next)) {
      if (item.action !== 'download') continue
      downloadedBytes += item.downloadedBytes
      totalBytes += item.totalBytes
    }
    if (task.plan && !task.plan.components.length)
      totalBytes = Math.max(totalBytes, task.plan.downloadBytes)
    this.patch({
      components: next,
      phase,
      currentComponent: id,
      downloadedBytes,
      totalBytes,
      speedBps: phase === 'downloading' ? component.speedBps : undefined,
      mirrorId: component.mirrorId,
      cancellable: phase !== 'activating',
    })
  }
}
