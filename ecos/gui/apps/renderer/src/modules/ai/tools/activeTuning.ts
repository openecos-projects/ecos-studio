import { isActiveTuningStatus, type TuningSessionStatus } from '@ecos/ai-core/tuning'
import {
  normalizeLocalPath,
  type RunnerActiveOperationSummary,
} from '@ecos-studio/shared'

export function findActiveTuning(
  sessions: RunnerActiveOperationSummary[] | undefined,
  projectRoot: string | undefined,
  workspaceId: string | undefined,
) {
  if (!projectRoot || !workspaceId) return
  const normalizedRoot = normalizeLocalPath(projectRoot)
  return sessions?.find(
    (item) =>
      item.kind === 'tuning' &&
      normalizeLocalPath(item.projectRoot) === normalizedRoot &&
      item.workspaceId === workspaceId &&
      isActiveTuningStatus(item.status as TuningSessionStatus),
  )
}
