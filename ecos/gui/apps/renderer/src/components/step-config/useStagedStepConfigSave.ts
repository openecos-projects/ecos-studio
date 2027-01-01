import { computed, ref, watch, type Ref } from 'vue'
import {
  readWorkspaceStepConfigurationApi,
  updateWorkspaceStepConfigurationApi,
} from '@/api/workspace'
import { useChipViewerBridge } from '@/composables/useChipViewerBridge'
import { useWorkspaceLifecycle } from '@/composables/useWorkspaceLifecycle'
import { useWorkspace } from '@/composables/useWorkspace'
import {
  isFlowExecutionActiveForWorkspace,
  useFlowRunner,
} from '@/composables/useFlowRunner'
import type { BackendFlowStage } from '@/composables/useBackendFlowStages'
import { useI18n } from '@/i18n'
import type { EccWorkspaceParameterRecord } from '@ecos-studio/shared'
import { isHistoricalStep, sameFlowStepName } from '@/api/type'
import {
  externalParameterConflicts,
  restoredInheritedParameters,
  workspaceParameterKey,
  splitStepParameterPatch,
  type createStepConfigSession,
} from './stepConfigSession'
import { formatExternalConflicts } from './stepConfigMetadata'
import {
  computeDownstreamInvalidation,
  needsInvalidationConfirmation,
  sortEditedSteps,
} from './stepInvalidationPreview'

export function hasChipViewerEdits(
  viewer: Pick<ReturnType<typeof useChipViewerBridge>, 'dirty' | 'saving'>,
) {
  return Boolean(viewer.dirty.value || viewer.saving.value)
}

export function useStagedStepConfigSave(
  drafts: ReturnType<typeof createStepConfigSession>,
  stages: Readonly<Ref<BackendFlowStage[]>>,
  flowProjectionAvailable: Readonly<Ref<boolean>> | undefined,
  close: () => void,
  onSaved?: (parameters: Map<string, unknown>) => void,
) {
  const { t } = useI18n()
  const { showToast } = useWorkspace()
  const lifecycle = useWorkspaceLifecycle()
  const { runFlow, runAllFlow } = useFlowRunner()
  const viewer = useChipViewerBridge(() => lifecycle.session.value.projectRoot)
  const saving = ref(false)
  const failedSave = ref('')
  const saveError = computed(
    () => failedSave.value || formatExternalConflicts(drafts.conflicts.value, t),
  )
  const previewOpen = ref(false)
  const orderedSteps = computed(() =>
    sortEditedSteps([...drafts.pending.value.keys()], stages.value),
  )
  const preview = computed(() => (previewOpen.value ? buildPreview() : null))
  const locked = computed(() => {
    const workspace = lifecycle.session.value
    return (
      stages.value.some((stage) => isHistoricalStep(stage.stepId ?? stage.path)) ||
      workspace.state !== 'active' ||
      !workspace.workspaceId ||
      isFlowExecutionActiveForWorkspace(workspace.projectRoot)
    )
  })

  watch(
    [
      lifecycle.currentSessionId,
      () => lifecycle.session.value.workspaceId,
      () => lifecycle.session.value.projectRoot,
    ],
    () => {
      drafts.clear()
      previewOpen.value = false
      failedSave.value = ''
      saving.value = false
    },
    { flush: 'sync' },
  )

  function buildPreview() {
    return computeDownstreamInvalidation(
      orderedSteps.value.flatMap((step) => drafts.pending.value.get(step) ?? []),
      stages.value,
      {
        flowProjectionAvailable:
          flowProjectionAvailable?.value ?? stages.value.length > 0,
      },
    )
  }

  async function requestSave() {
    if (saving.value || locked.value || !orderedSteps.value.length) return
    const impact = buildPreview()
    if (needsInvalidationConfirmation(impact)) {
      previewOpen.value = true
      return
    }
    await save(false)
  }

  async function save(rerun: boolean) {
    if (saving.value || locked.value || !orderedSteps.value.length) return
    const scope = lifecycle.session.value
    const revision = scope.workspaceRevision
    if (typeof revision !== 'number') {
      previewOpen.value = false
      failedSave.value = t('stepConfigRevisionUnavailable')
      return
    }
    const impact = buildPreview()
    const isCurrent = () => {
      const current = lifecycle.session.value
      return (
        lifecycle.isCurrentSession(scope.sessionId) &&
        current.workspaceId === scope.workspaceId &&
        current.projectRoot === scope.projectRoot
      )
    }
    saving.value = true
    failedSave.value = ''
    previewOpen.value = false
    let nextRevision = revision
    const savedSteps: string[] = []
    const savedParameters = new Map<string, unknown>()
    let failedStep: string | undefined
    let allSaved = false
    let refreshRequired = false
    const batches = orderedSteps.value.flatMap((step) => {
      const changes = drafts.pending.value.get(step)
      return changes?.length ? [changes] : []
    })
    try {
      if (
        batches.some((changes) =>
          changes.some((change) => change.baseRevision !== revision),
        )
      ) {
        const live = await lifecycle.runForSession(scope.sessionId, () =>
          Promise.all(
            batches.map(([change]) =>
              readWorkspaceStepConfigurationApi({
                step: change!.persistedStepId,
                workspaceHandle: scope.workspaceId,
              }),
            ),
          ),
        )
        if (!isCurrent()) return
        if (!live || lifecycle.session.value.workspaceRevision !== revision) {
          throw new Error(t('stepConfigRevisionUnavailable'))
        }
        const conflicts = batches.flatMap((changes, index) => {
          const result = live[index]
          if (
            result?.status !== 'available' ||
            result.stepId !== changes[0]!.persistedStepId ||
            result.workspaceRevision !== revision
          ) {
            throw new Error(t('stepConfigRevisionUnavailable'))
          }
          return externalParameterConflicts(
            changes,
            Object.fromEntries(
              result.parameters.map(({ param, value }) => [param, value]),
            ),
          )
        })
        if (conflicts.length) {
          failedSave.value = formatExternalConflicts(conflicts, t)
          return
        }
        drafts.rebase(batches.flat(), revision)
      } else if (drafts.conflicts.value.length) {
        return
      }

      for (const changes of batches) {
        const { persistedStepId, stepLabel } = changes[0]!
        failedStep = stepLabel
        if (!isCurrent()) return
        if (locked.value) throw new Error(t('stepConfigSaveUnavailable'))
        const patch = Object.fromEntries(
          changes.map(({ param, after }) => [param, after]),
        )
        const parameterBatch = splitStepParameterPatch(patch)
        const result = await lifecycle.runForSession(scope.sessionId, () => {
          refreshRequired = true
          return updateWorkspaceStepConfigurationApi({
            commandId: crypto.randomUUID(),
            expectedWorkspaceRevision: nextRevision,
            ...parameterBatch,
            stepId: persistedStepId,
            workspaceHandle: scope.workspaceId,
          })
        })
        if (!isCurrent()) return
        if (
          !result ||
          !('workspaceRevision' in result) ||
          typeof result.workspaceRevision !== 'number'
        ) {
          throw new Error(t('stepConfigRevisionUnavailable'))
        }
        nextRevision = result.workspaceRevision
        savedSteps.push(stepLabel)
        lifecycle.updateWorkspaceRevision(nextRevision, scope.sessionId)
        let effective: EccWorkspaceParameterRecord[] = []
        try {
          if (parameterBatch.unsetParameters?.length) {
            const live = await lifecycle.runForSession(scope.sessionId, () =>
              readWorkspaceStepConfigurationApi({
                step: persistedStepId,
                workspaceHandle: scope.workspaceId,
              }),
            )
            if (!isCurrent()) return
            if (
              live?.status !== 'available' ||
              !sameFlowStepName(live.stepId, persistedStepId) ||
              live.workspaceRevision !== nextRevision ||
              !parameterBatch.unsetParameters.every((param) =>
                live.parameters.some((record) => record.param === param),
              )
            ) {
              throw new Error(t('stepConfigRevisionUnavailable'))
            }
            effective = live.parameters
            const restored = restoredInheritedParameters(
              effective,
              parameterBatch.unsetParameters,
            )
            if (restored.length) {
              showToast({
                severity: 'info',
                summary: t('stepConfigRestoredInherited', {
                  parameters: restored.join(', '),
                }),
              })
            }
          }
        } catch {
          if (isCurrent()) failedSave.value = t('stepConfigRefreshEffectiveFailed')
          return
        } finally {
          if (isCurrent()) {
            if (onSaved) {
              for (const { param, after } of changes) {
                const replacement =
                  after === null
                    ? effective.find((record) => record.param === param)?.value
                    : after
                if (replacement != null) {
                  const key = workspaceParameterKey(persistedStepId, param)
                  savedParameters.set(key, replacement)
                }
              }
            }
            drafts.markSaved(changes, effective)
          }
        }
      }
      allSaved = true
      if (savedParameters.size) onSaved?.(savedParameters)
      if (!rerun || !impact.earliestStepId) return
      await viewer.whenHydrated()
      if (!isCurrent()) return
      if (locked.value) {
        failedSave.value = t('stepConfigSavedRerunFailed', {
          detail: t('stepConfigSaveUnavailable'),
        })
        return
      }
      if (hasChipViewerEdits(viewer)) {
        failedSave.value = t('stepConfigSavedRerunFailed', {
          detail: t('chipViewerProtectEdits'),
        })
        return
      }
      // Refresh before dispatch so the renderer and runner see the new revision.
      if (refreshRequired) {
        invalidate(scope.sessionId)
        refreshRequired = false
      }
      close()
      if (impact.startsWithFirstStep) await runAllFlow({ rerun: true })
      else
        await runFlow({
          step: impact.earliestStepId,
          rerun: true,
          resetDependents: true,
        })
    } catch (cause) {
      if (isCurrent()) {
        const detail = cause instanceof Error ? cause.message : String(cause)
        if (allSaved) failedSave.value = t('stepConfigSavedRerunFailed', { detail })
        else if (savedSteps.length && failedStep) {
          failedSave.value = t('stepConfigPartialSave', {
            saved: savedSteps.join(', '),
            failed: failedStep,
            revision: nextRevision,
            detail,
            remaining: [...drafts.pending.value.values()].flat().length,
          })
        } else {
          failedSave.value = failedStep
            ? t('stepConfigStepSaveFailed', { step: failedStep, detail })
            : t('stepConfigSaveFailed', { detail })
        }
      }
    } finally {
      if (isCurrent()) {
        if (!allSaved && savedParameters.size) onSaved?.(savedParameters)
        if (refreshRequired) invalidate(scope.sessionId)
        saving.value = false
      }
    }
  }

  function invalidate(sessionId: string) {
    lifecycle.invalidate(['step-config', 'step', 'flow'], {
      reason: 'step-config-save',
      sessionId,
    })
  }

  function clearSaveError() {
    failedSave.value = ''
  }

  return {
    clearSaveError,
    locked,
    preview,
    previewOpen,
    requestSave,
    save,
    saveError,
    saving,
  }
}
