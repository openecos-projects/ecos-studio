<template>
  <div class="flow-run-control">
    <button
      type="button"
      class="flow-run-icon-button flow-run-start-button"
      :aria-busy="flowRunControlBusy"
      :disabled="flowRunControlBusy"
      :title="runButtonLabel"
      @click="handleRunRequest"
    >
      <i
        :class="flowRunControlBusy ? 'ri-loader-4-line animate-spin' : 'ri-play-fill'"
        aria-hidden="true"
      />
    </button>
    <button
      v-if="cancelableOperation"
      type="button"
      class="flow-run-stop-button"
      :aria-label="t('flowStopLabel')"
      :title="t('flowStopLabel')"
      :disabled="canceling || cancelableOperation.cancelRequested"
      @click="void stopFlow()"
    >
      <i class="ri-stop-fill" aria-hidden="true" />
      {{ t('flowStop') }}
    </button>
  </div>

  <Dialog
    v-model:visible="rerunConfirmationVisible"
    modal
    :header="
      needsRerunConfirmation
        ? t('flowRerunHeader', { target: runTargetLabel })
        : w('preflight')
    "
    :style="{ width: 'min(420px, calc(100vw - 32px))' }"
    :draggable="false"
  >
    <ExperimentCard
      v-if="physicalFlow && rerunConfirmationVisible"
      ref="card"
      :handle="workspaceSession.workspaceId"
    />
    <p v-if="needsRerunConfirmation" class="flow-run-dialog-copy">
      {{ t('flowRerunMessage', { target: runTargetLabel }) }}
    </p>
    <div class="flow-run-dialog-actions">
      <button
        type="button"
        class="flow-run-dialog-button"
        @click="rerunConfirmationVisible = false"
      >
        {{ t('cancel') }}
      </button>
      <button
        type="button"
        class="flow-run-dialog-button is-primary"
        :disabled="card?.loading"
        @click="confirmRerun"
      >
        {{ needsRerunConfirmation ? t('flowRerunConfirm') : w('run') }}
      </button>
    </div>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import Dialog from 'primevue/dialog'
import ExperimentCard from '../workbench-v2/ExperimentCard.vue'
import { useWorkbenchI18n } from '../workbench-v2/workbenchV2I18n'
import { normalizeLocalPath } from '@ecos-studio/shared'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { isHistoricalStep, StateEnum } from '@/api/type'
import { useCurrentStage } from '@/composables/useCurrentStage'
import { useFlowRunner } from '@/composables/useFlowRunner'
import { useBackendFlowStages } from '@/composables/useBackendFlowStages'
import { useSubflow } from '@/composables/useSubflow'
import { useWorkspace } from '@/composables/useWorkspace'
import { useChipViewerBridge } from '@/composables/useChipViewerBridge'
import { useI18n } from '@/i18n'
import { flowNodeStatus, type FlowNodeStatus } from './flowStatus'

const props = defineProps<{ step?: string; status?: FlowNodeStatus }>()

const { w } = useWorkbenchI18n()
const card = ref<InstanceType<typeof ExperimentCard>>()
const rerunConfirmationVisible = ref(false)
const preparingRerun = ref(false)
const { currentStage } = useCurrentStage()
const { isRunning, runFlow, runAllFlow } = useFlowRunner()
const {
  dynamicFlowStages,
  refreshFlowStages,
  setFirstRunStepOngoing,
  setRunStepOngoingByPath,
} = useBackendFlowStages()
const { overallStatus } = useSubflow()
const {
  backendRuntimeEvents,
  currentProject,
  ensureApiReady,
  showToast,
  workspaceSession,
} = useWorkspace()
const { t } = useI18n()
const backgroundOperations = useBackgroundOperationStore()
const canceling = ref(false)
const cancelableOperation = computed(() => {
  // The session's workspaceId is the ECC runtime handle. workspace.cancel requires
  // both a non-empty operationId and workspaceHandle, so ignore handleless records.
  const handle = workspaceSession.value.workspaceId?.trim() ?? ''
  const directory = normalizeLocalPath(currentProject.value?.path ?? '')
  const active = backgroundOperations.operations.filter(
    ({ state, workspaceHandle, operationId }) =>
      (state === 'running' || state === 'queued') &&
      Boolean(workspaceHandle?.trim()) &&
      Boolean(operationId?.trim()),
  )
  const candidates = handle
    ? active.filter((operation) => operation.workspaceHandle?.trim() === handle)
    : active.filter(
        (operation) =>
          Boolean(directory) &&
          normalizeLocalPath(operation.workspaceDirectory) === directory,
      )
  return candidates.find((operation) => operation.interruptibility !== 'forbidden')
})

async function stopFlow(): Promise<void> {
  const operation = cancelableOperation.value
  if (!operation || operation.cancelRequested || canceling.value) return
  canceling.value = true
  try {
    await backgroundOperations.cancelOperation(operation)
  } catch (error) {
    showToast({
      severity: 'error',
      summary: t('flowStopFailed'),
      detail: error instanceof Error ? error.message : String(error),
      life: 6000,
    })
  } finally {
    canceling.value = false
  }
}

const viewer = useChipViewerBridge(() => currentProject.value?.path)
const chipViewerSaving = viewer.saving
const latestRuntimeEvent = computed(
  () => backendRuntimeEvents.value[backendRuntimeEvents.value.length - 1],
)

const flowRunControlBusy = computed(
  () =>
    preparingRerun.value ||
    isRunning.value ||
    dynamicFlowStages.value.some((stage) =>
      isHistoricalStep(stage.stepId ?? stage.path),
    ) ||
    dynamicFlowStages.value.some((stage) => flowNodeStatus(stage.state) === 'running') ||
    chipViewerSaving.value,
)
const targetStep = computed(() => props.step ?? currentStage.value)
const isHomeStage = computed(() => !props.step && currentStage.value === 'home')
const runTargetLabel = computed(
  () => props.step ?? t(isHomeStage.value ? 'flowRerunFullFlow' : 'flowRerunThisStep'),
)
const runButtonLabel = computed(() =>
  chipViewerSaving.value
    ? t('chipViewerSavingEdits')
    : isHomeStage.value
      ? 'Run full flow'
      : 'Run current step',
)
const hasFinishedFlow = computed(
  () =>
    dynamicFlowStages.value.length > 0 &&
    dynamicFlowStages.value.every((stage) => {
      const status = flowNodeStatus(stage.state)
      return (
        status === 'succeeded' ||
        status === 'warning' ||
        status === 'failed' ||
        status === 'skipped'
      )
    }),
)
const hasFinishedStep = computed(() =>
  props.status
    ? ['succeeded', 'warning', 'failed', 'skipped'].includes(props.status)
    : overallStatus.value === 'completed' || overallStatus.value === 'failed',
)
const physicalFlow = computed(
  () => isHomeStage.value && currentProject.value?.designTool !== 'frontend',
)
const needsRerunConfirmation = computed(() =>
  isHomeStage.value ? hasFinishedFlow.value : hasFinishedStep.value,
)

const runTarget = computed(() => ({
  workspacePath: currentProject.value?.path,
  sessionId: workspaceSession.value.sessionId,
  step: targetStep.value,
  fullFlow: isHomeStage.value,
}))
type RunTarget = typeof runTarget.value
const rerunTarget = ref<RunTarget | null>(null)

function isCurrentRunTarget(target: RunTarget): boolean {
  const current = runTarget.value
  return (
    target.workspacePath === current.workspacePath &&
    target.sessionId === current.sessionId &&
    target.step === current.step &&
    target.fullFlow === current.fullFlow
  )
}

watch(
  runTarget,
  () => {
    if (rerunTarget.value && !isCurrentRunTarget(rerunTarget.value)) {
      rerunConfirmationVisible.value = false
      rerunTarget.value = null
    }
  },
  { flush: 'sync' },
)

async function handleRunRequest(): Promise<void> {
  if (flowRunControlBusy.value) return
  if (needsRerunConfirmation.value || physicalFlow.value) {
    rerunTarget.value = runTarget.value
    rerunConfirmationVisible.value = true
    return
  }
  await executeRun(false)
}

async function confirmRerun(): Promise<void> {
  const target = rerunTarget.value
  const visible = rerunConfirmationVisible.value
  rerunConfirmationVisible.value = false
  rerunTarget.value = null
  if (visible && target && isCurrentRunTarget(target))
    await executeRun(needsRerunConfirmation.value, target)
}

async function executeRun(rerun: boolean, target = runTarget.value): Promise<void> {
  if (flowRunControlBusy.value) return

  preparingRerun.value = true
  const { step, fullFlow } = target
  try {
    if (!(await ensureApiReady())) {
      if (isCurrentRunTarget(target)) await refreshFlowStages()
      return
    }
    await viewer.whenHydrated()
    if (!isCurrentRunTarget(target) || !canRunWithViewer()) return

    const eventBeforeStart = latestRuntimeEvent.value
    const result = fullFlow
      ? await runAllFlow({ rerun })
      : await runFlow({
          rerun,
          resetDependents: rerun,
          ...(props.step ? { step } : {}),
        })
    const started = fullFlow
      ? result?.state === 'queued' || result?.state === 'running'
      : result?.state === StateEnum.Ongoing
    if (
      !started ||
      !isCurrentRunTarget(target) ||
      eventBeforeStart !== latestRuntimeEvent.value
    )
      return

    if (fullFlow) setFirstRunStepOngoing({ resetAll: rerun })
    else setRunStepOngoingByPath(step)
  } finally {
    preparingRerun.value = false
  }
}

function canRunWithViewer(): boolean {
  if (!viewer.dirty.value && !viewer.saving.value) return true

  showToast({
    severity: 'warn',
    summary: t('chipViewerCloseFirst'),
    detail: t('chipViewerProtectEdits'),
    life: 15000,
  })
  return false
}
</script>

<style scoped>
.flow-run-control {
  display: inline-flex;
  gap: 4px;
}
.flow-run-control .flow-run-stop-button {
  width: auto;
  padding-inline: 6px;
  color: var(--danger-color);
}

.flow-run-icon-button,
.flow-run-stop-button {
  align-items: center;
  background: transparent;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  color: var(--text-secondary);
  cursor: pointer;
  display: inline-flex;
  height: 25px;
  justify-content: center;
  padding: 0;
  width: 25px;
}

.flow-run-icon-button:hover:not(:disabled),
.flow-run-stop-button:hover:not(:disabled) {
  border-color: var(--accent-color);
  color: var(--accent-color);
}

.flow-run-start-button {
  background: var(--accent-action);
  border-color: var(--accent-color);
  color: var(--accent-text);
}

.flow-run-start-button:hover:not(:disabled) {
  background: var(--accent-action-hover);
  color: var(--accent-text);
}

.flow-run-icon-button:disabled,
.flow-run-stop-button:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.flow-run-dialog-copy {
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.55;
  margin: 0;
}

.flow-run-dialog-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  margin-top: 22px;
}

.flow-run-dialog-button {
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  color: var(--text-primary);
  cursor: pointer;
  font-size: 12px;
  min-width: 76px;
  padding: 7px 10px;
}

.flow-run-dialog-button:hover {
  border-color: var(--accent-color);
  color: var(--accent-color);
}

.flow-run-dialog-button.is-primary {
  background: var(--accent-action);
  border-color: var(--accent-color);
  color: var(--accent-text);
}

.flow-run-dialog-button.is-primary:hover {
  background: var(--accent-action-hover);
}
</style>
