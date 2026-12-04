<template>
  <slot
    :run="handleRunRequest"
    :run-from="requestFromStep"
    :cancel="cancelFlowRun"
    :disabled="flowRunControlDisabled"
    :can-cancel="showInlineCancel && (canCancelFlowRun || cancellingFlowRun)"
    :cancelling="cancellingFlowRun"
  >
    <div class="flow-run-control" :class="{ 'flow-step-actions': showStepActions }">
      <button
        type="button"
        :class="
          showStepActions
            ? 'flow-run-dialog-button is-primary'
            : 'flow-run-icon-button flow-run-start-button'
        "
        :aria-busy="flowRunControlBusy"
        :disabled="flowRunControlDisabled"
        :title="runButtonLabel"
        :aria-label="runButtonLabel"
        @click="handleRunRequest"
      >
        <i
          :class="flowRunControlBusy ? 'ri-loader-4-line animate-spin' : 'ri-play-fill'"
          aria-hidden="true"
        />
        <span v-if="showStepActions">{{ runButtonLabel }}</span>
      </button>
      <button
        v-if="showInlineCancel"
        type="button"
        class="flow-run-dialog-button flow-run-cancel-button"
        :disabled="!canCancelFlowRun"
        :aria-label="cancellingFlowRun ? 'Cancelling flow' : 'Cancel running flow'"
        :title="cancellingFlowRun ? 'Cancellation requested' : 'Cancel running flow'"
        @click.stop="void cancelFlowRun()"
      >
        {{ cancellingFlowRun ? 'Cancelling…' : 'Cancel' }}
      </button>
      <button
        v-if="showStepActions && props.step"
        type="button"
        class="flow-run-dialog-button"
        :disabled="flowRunControlDisabled"
        @click="requestFromStep"
      >
        Run from this step
      </button>
    </div>
  </slot>

  <Dialog
    v-model:visible="rerunConfirmationVisible"
    modal
    :header="runFromStep ? 'Run from this step?' : `Run ${runTargetLabel} again?`"
    :style="{ width: 'min(420px, calc(100vw - 32px))' }"
    :draggable="false"
  >
    <p class="flow-run-dialog-copy">
      {{
        runFromStep
          ? `Run ${runTargetLabel} and the later steps in this workspace. This replaces any existing results for those steps.`
          : `Running ${runTargetLabel} again will replace its current execution results.`
      }}
    </p>
    <div class="flow-run-dialog-actions">
      <button
        type="button"
        class="flow-run-dialog-button"
        @click="rerunConfirmationVisible = false"
      >
        Cancel
      </button>
      <button
        type="button"
        class="flow-run-dialog-button is-primary"
        @click="confirmRerun"
      >
        {{ runFromStep ? 'Run from this step' : 'Run again' }}
      </button>
    </div>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Dialog from 'primevue/dialog'
import { normalizeLocalPath } from '@ecos-studio/shared'
import { getStepMetadata } from '@/api/type'
import { useCurrentStage } from '@/composables/useCurrentStage'
import { useFlowRunner } from '@/composables/useFlowRunner'
import { useBackendFlowStages } from '@/composables/useBackendFlowStages'
import { useSubflow } from '@/composables/useSubflow'
import { useWorkspace } from '@/composables/useWorkspace'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { getDesktopApi } from '@/platform/desktop'
import { useOptimizationEpisodeStore } from '@/stores/optimizationEpisodeStore'
import { flowNodeStatus, type FlowNodeStatus } from './flowStatus'

const props = defineProps<{
  step?: string
  status?: FlowNodeStatus
  showStepActions?: boolean
}>()

const rerunConfirmationVisible = ref(false)
const runFromStep = ref(false)
const preparingRerun = ref(false)
const { currentStage } = useCurrentStage()
const { isRunning, runFlow, runAllFlow } = useFlowRunner()
const {
  activeRun,
  activeOperation,
  dynamicFlowStages,
  refreshFlowStages,
  setFirstRunStepOngoing,
  setRunStepOngoingByPath,
} = useBackendFlowStages()
const { overallStatus } = useSubflow()
const { currentProject, ensureApiReady, showToast, workspaceSession } = useWorkspace()
const backgroundOperations = useBackgroundOperationStore()
const optimizationEpisodes = useOptimizationEpisodeStore()
const chipViewerSaving = ref(false)
let unsubscribeChipViewerState: (() => void) | undefined

const flowRunControlBusy = computed(
  () =>
    preparingRerun.value ||
    isRunning.value ||
    activeRun.value !== null ||
    dynamicFlowStages.value.some((stage) => flowNodeStatus(stage.state) === 'running') ||
    chipViewerSaving.value,
)
const activeRunOperation = computed(() => {
  const run = activeRun.value
  const operation = activeOperation.value
  return run && operation?.operationId === run.operationId ? operation : undefined
})
const cancellingFlowRun = computed(
  () =>
    activeRun.value?.state === 'cancelling' ||
    activeRunOperation.value?.cancelRequested === true,
)
const showInlineCancel = computed(
  () =>
    activeRun.value !== null &&
    (activeRun.value.cancellable ||
      activeRun.value.state === 'cancelling' ||
      Boolean(activeRunOperation.value)),
)
const canCancelFlowRun = computed(
  () =>
    activeRun.value?.cancellable === true &&
    Boolean(activeRunOperation.value) &&
    !cancellingFlowRun.value,
)
const parentRunGuarded = computed(() =>
  Boolean(
    optimizationEpisodes.episodeForParent(
      workspaceSession.value.workspaceId,
      currentProject.value?.path,
    ),
  ),
)
const flowRunControlDisabled = computed(
  () => flowRunControlBusy.value || parentRunGuarded.value,
)
const targetStep = computed(() => props.step ?? currentStage.value)
const isHomeStage = computed(() => !props.step && currentStage.value === 'home')
const runTargetLabel = computed(
  () =>
    (props.step && (getStepMetadata(props.step)?.label ?? props.step)) ||
    (isHomeStage.value ? 'the full flow' : 'this step'),
)
const runButtonLabel = computed(() =>
  parentRunGuarded.value
    ? 'Optimization is running in the background.'
    : chipViewerSaving.value
      ? 'Chip Viewer is saving layout edits'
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
const needsRerunConfirmation = computed(() =>
  isHomeStage.value ? hasFinishedFlow.value : hasFinishedStep.value,
)

async function refreshChipViewerSaving(): Promise<void> {
  const projectPath = currentProject.value?.path
  const requestedStep = targetStep.value || 'Home'
  if (!projectPath) {
    chipViewerSaving.value = false
    return
  }
  try {
    const status = await getDesktopApi().chipViewer.isOpen({
      projectPath,
      step: requestedStep,
    })
    if (
      currentProject.value?.path !== projectPath ||
      (targetStep.value || 'Home') !== requestedStep
    ) {
      return
    }
    chipViewerSaving.value = status.saving === true
  } catch {
    if (
      currentProject.value?.path === projectPath &&
      (targetStep.value || 'Home') === requestedStep
    ) {
      chipViewerSaving.value = false
    }
  }
}

watch([() => currentProject.value?.path, targetStep], () => {
  void refreshChipViewerSaving()
})

onMounted(() => {
  unsubscribeChipViewerState = getDesktopApi().chipViewer.onStateChanged((event) => {
    if (
      !currentProject.value?.path ||
      normalizeLocalPath(event.projectPath) !==
        normalizeLocalPath(currentProject.value.path)
    ) {
      return
    }
    if (event.step && event.step !== (targetStep.value || 'Home')) return
    chipViewerSaving.value = event.saving
  })
  void refreshChipViewerSaving()
})

onBeforeUnmount(() => {
  unsubscribeChipViewerState?.()
})

async function handleRunRequest(): Promise<void> {
  if (flowRunControlDisabled.value) return
  runFromStep.value = false
  if (needsRerunConfirmation.value) {
    rerunConfirmationVisible.value = true
    return
  }
  await executeRun(false)
}

function requestFromStep(): void {
  if (flowRunControlDisabled.value) return
  runFromStep.value = true
  rerunConfirmationVisible.value = true
}

async function cancelFlowRun(): Promise<void> {
  const operation = activeRunOperation.value
  if (!canCancelFlowRun.value || !operation) return

  try {
    await backgroundOperations.cancelOperation(operation)
  } catch (error) {
    showToast({
      severity: 'error',
      summary: 'Unable to Cancel Flow',
      detail: error instanceof Error ? error.message : String(error),
      life: 15000,
    })
  }
}

async function confirmRerun(): Promise<void> {
  rerunConfirmationVisible.value = false
  await executeRun(true, runFromStep.value ? props.step : undefined)
}

async function executeRun(rerun: boolean, fromStep?: string): Promise<void> {
  if (flowRunControlDisabled.value) return

  preparingRerun.value = true
  try {
    if (!(await ensureApiReady())) {
      await refreshFlowStages()
      return
    }
    if (rerun) {
      try {
        if (!isHomeStage.value && !(await canRerunCurrentStep())) return
      } catch (error) {
        showToast({
          severity: 'error',
          summary: 'Unable to Prepare Rerun',
          detail: error instanceof Error ? error.message : String(error),
          life: 15000,
        })
        return
      }
    }
  } finally {
    preparingRerun.value = false
  }

  if (fromStep) {
    setRunStepOngoingByPath(fromStep)
    await runAllFlow({ fromStep, rerun })
    return
  }

  if (isHomeStage.value) {
    setFirstRunStepOngoing({ resetAll: rerun })
    await runAllFlow({ rerun })
    return
  }

  setRunStepOngoingByPath(targetStep.value)
  await runFlow({
    rerun,
    resetDependents: rerun,
    ...(props.step ? { step: props.step } : {}),
  })
}

async function canRerunCurrentStep(): Promise<boolean> {
  const projectPath = currentProject.value?.path
  if (!projectPath) return true

  const viewer = await getDesktopApi().chipViewer.isOpen({
    projectPath,
    step: targetStep.value,
  })
  if (!viewer.open) return true

  showToast({
    severity: 'warn',
    summary: 'Close Chip Viewer First',
    detail: 'Close the rendered layout for this step before rerunning it.',
    life: 15000,
  })
  return false
}
</script>

<style scoped>
.flow-run-control {
  display: flex;
  gap: 6px;
}
.flow-step-actions {
  flex-wrap: wrap;
  gap: 8px;
}
.flow-step-actions .is-primary i {
  margin-inline-end: 4px;
}
.flow-step-actions button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.flow-run-icon-button {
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

.flow-run-icon-button:hover:not(:disabled) {
  border-color: var(--accent-color);
  color: var(--accent-color);
}

.flow-run-start-button {
  background: var(--accent-color);
  border-color: var(--accent-color);
  color: #fff;
}

.flow-run-start-button:hover:not(:disabled) {
  color: #fff;
  opacity: 0.85;
}

.flow-run-icon-button:disabled {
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
  background: var(--accent-color);
  border-color: var(--accent-color);
  color: #fff;
}
.flow-run-cancel-button {
  min-height: 25px;
  padding: 4px 8px;
}
</style>
