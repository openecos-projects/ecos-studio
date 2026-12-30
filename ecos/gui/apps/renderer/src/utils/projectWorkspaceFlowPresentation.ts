import { useI18n } from '@/i18n'
import type { ProjectWorkspaceFlowState } from '@ecos-studio/shared'
import type { ProjectFlowStatusHint } from './backendProjectManagement'

export function workspaceFlowHint(
  flow?: ProjectWorkspaceFlowState,
): ProjectFlowStatusHint {
  const { t } = useI18n()
  if (!flow) return { state: 'unstart', label: t('projectsLoadingStatus') }
  if (flow.issue === 'unavailable')
    return { state: 'warning', label: t('projectsStatusUnavailable') }
  if (flow.issue === 'interrupted')
    return { state: 'failed', label: t('analysisStatusInterrupted') }
  if (flow.running) {
    const step = Object.entries(flow.steps).find(([, state]) => state === 'running')?.[0]
    return {
      state: 'running',
      label: step ? t('projectsRunningStep', { step }) : t('flowStepRunning'),
    }
  }
  const states = Object.values(flow.steps)
  if (!flow.cancelled && states.includes('failed'))
    return { state: 'failed', label: t('flowStepFailed') }
  if (flow.cancelled || states.includes('cancelled'))
    return { state: 'cancelled', label: t('flowStepCancelled') }
  if (!states.length) return { state: 'warning', label: t('projectsStatusUnavailable') }
  const completed = states.filter((state) =>
    ['success', 'reused', 'skipped', 'warning'].includes(state),
  ).length
  if (!completed) return { state: 'unstart', label: t('analysisStatusNotStarted') }
  if (completed !== states.length)
    return {
      state: 'unstart',
      label: t('projectsCompletedSteps', { count: completed, total: states.length }),
    }
  if (states.includes('warning'))
    return { state: 'warning', label: t('projectsCompletedWarnings') }
  return { state: 'success', label: t('dashboardCompleted') }
}
