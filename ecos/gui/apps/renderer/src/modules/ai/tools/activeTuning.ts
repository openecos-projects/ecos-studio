import { isActiveTuningStatus, type TuningSessionStatus } from '@ecos/ai-core/tuning'
import type { RunnerActiveOperationSummary } from '@ecos-studio/shared'

export function findActiveTuning(
  sessions: RunnerActiveOperationSummary[] | undefined,
  projectRoot: string | undefined,
  workspaceId: string | undefined,
) {
  if (!projectRoot || !workspaceId) return
  return sessions?.find(
    (item) =>
      item.kind === 'tuning' &&
      item.projectRoot === projectRoot &&
      item.workspaceId === workspaceId &&
      isActiveTuningStatus(item.status as TuningSessionStatus),
  )
}
