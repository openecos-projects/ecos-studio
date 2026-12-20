import type {
  EcosupEvent,
  EcosupSelection,
  EcosupTask,
  EcosupTaskPhase,
  EcosupComponentProgress,
} from '@ecos-studio/shared'

// Older bridges publish absolute component offsets without coordinator snapshots.
const phases: Record<string, EcosupTaskPhase> = {
  verify: 'verifying',
  verifying: 'verifying',
  extract: 'extracting',
  extracting: 'extracting',
  materialize: 'materializing',
  materializing: 'materializing',
  probe: 'self_check',
  self_check: 'self_check',
  activate: 'activating',
  activating: 'activating',
  binding: 'binding',
  cancelling: 'cancelling',
  resolving: 'resolving',
  downloading: 'downloading',
}

export function applyLegacyProgress(
  task: EcosupTask,
  event: Extract<
    EcosupEvent,
    { event: 'plan' | 'stage' | 'download_progress' | 'mirror_switch' }
  >,
  selection: EcosupSelection,
) {
  if (event.event === 'plan') {
    task.plan = {
      planId: '',
      selection,
      snapshotDigest: event.snapshot_digest,
      components: event.components ?? [],
      downloadBytes: event.download_bytes,
      reusedBytes: event.reused_bytes,
      requiredDiskBytes: event.required_disk_bytes,
      availableDiskBytes: event.available_disk_bytes,
      diskOk:
        event.disk_ok !== false &&
        event.available_disk_bytes >= event.required_disk_bytes,
    }
    task.components = Object.fromEntries(
      task.plan.components.map(({ id, action, bytes }) => [
        id,
        {
          id,
          action,
          status: action === 'reuse' ? 'reused' : 'pending',
          totalBytes: bytes,
          downloadedBytes: 0,
        },
      ]),
    )
    task.currentComponent = task.speedBps = task.mirrorId = undefined
  } else {
    const id = event.component_id
    const previous = task.currentComponent && task.components[task.currentComponent]
    if (previous && previous.id !== id && previous.status === 'extracting')
      previous.status = 'done'
    const item: EcosupComponentProgress = Object.hasOwn(task.components, id)
      ? task.components[id]!
      : { id, action: 'download', status: 'pending', totalBytes: 0, downloadedBytes: 0 }
    if (event.event === 'stage') {
      task.phase = phases[event.phase] ?? task.phase
      if (task.phase === 'verifying' || task.phase === 'extracting') {
        item.status = task.phase
        item.downloadedBytes = item.totalBytes
      }
      task.cancellable = !['activating', 'binding', 'cancelling'].includes(task.phase)
    } else {
      task.phase = item.status = 'downloading'
      if (event.event === 'mirror_switch') {
        item.downloadedBytes = item.speedBps = 0
        item.mirrorId = event.to_mirror
      } else {
        item.totalBytes = event.total_bytes
        item.downloadedBytes = Math.min(event.total_bytes, event.downloaded_bytes)
        item.speedBps = event.speed_bps
        item.mirrorId = event.mirror_id
      }
    }
    task.components = { ...task.components, [id]: item }
    task.currentComponent = id
    task.mirrorId = item.mirrorId
    task.speedBps = task.phase === 'downloading' ? item.speedBps : undefined
  }
  task.totalBytes = task.downloadedBytes = 0
  for (const item of Object.values(task.components)) {
    if (item.action === 'reuse') continue
    task.totalBytes += item.totalBytes
    task.downloadedBytes += item.downloadedBytes
  }
  if (task.plan && !task.plan.components.length)
    task.totalBytes = Math.max(task.totalBytes, task.plan.downloadBytes)
}
