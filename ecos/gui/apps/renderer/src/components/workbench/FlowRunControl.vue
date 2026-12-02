<template>
  <div class="flow-run-control">
    <button
      type="button"
      class="flow-run-icon-button flow-run-start-button"
      :aria-busy="flowRunControlBusy"
      :disabled="flowRunControlDisabled"
      :title="runButtonLabel"
      @click="handleRunRequest"
    >
      <i
        :class="flowRunControlBusy ? 'ri-loader-4-line animate-spin' : 'ri-play-fill'"
        aria-hidden="true"
      />
    </button>
  </div>

  <Dialog
    v-model:visible="rerunConfirmationVisible"
    modal
    :header="`Run ${runTargetLabel} again?`"
    :style="{ width: 'min(420px, calc(100vw - 32px))' }"
    :draggable="false"
  >
    <p class="flow-run-dialog-copy">
      {{ runTargetLabel }} has already finished. Running it again will replace its current
      execution results.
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
        Run again
      </button>
    </div>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import Dialog from 'primevue/dialog'
import { StateEnum } from '@/api/type'
import { useCurrentStage } from '@/composables/useCurrentStage'
import { useFlowRunner } from '@/composables/useFlowRunner'
import { useBackendFlowStages } from '@/composables/useBackendFlowStages'
import { useSubflow } from '@/composables/useSubflow'
import { useWorkspace } from '@/composables/useWorkspace'
import { useChipViewerBridge } from '@/composables/useChipViewerBridge'
import { useI18n } from '@/i18n'
import { useOptimizationEpisodeStore } from '@/stores/optimizationEpisodeStore'
import { flowNodeStatus, type FlowNodeStatus } from './flowStatus'

const props = defineProps<{ step?: string; status?: FlowNodeStatus }>()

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
const optimizationEpisodes = useOptimizationEpisodeStore()
const { t } = useI18n()
const viewer = useChipViewerBridge(() => currentProject.value?.path)
const chipViewerSaving = viewer.saving
const latestRuntimeEvent = computed(
  () => backendRuntimeEvents.value[backendRuntimeEvents.value.length - 1],
)

const flowRunControlBusy = computed(
  () =>
    preparingRerun.value ||
    isRunning.value ||
    dynamicFlowStages.value.some((stage) => flowNodeStatus(stage.state) === 'running') ||
    chipViewerSaving.value,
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
  () => props.step ?? (isHomeStage.value ? 'the full flow' : 'this step'),
)
const runButtonLabel = computed(() =>
  parentRunGuarded.value
    ? 'Optimization is running in the background.'
    : chipViewerSaving.value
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
const needsRerunConfirmation = computed(() =>
  isHomeStage.value ? hasFinishedFlow.value : hasFinishedStep.value,
)

async function handleRunRequest(): Promise<void> {
  if (flowRunControlDisabled.value) return
  if (needsRerunConfirmation.value) {
    rerunConfirmationVisible.value = true
    return
  }
  await executeRun(false)
}

async function confirmRerun(): Promise<void> {
  rerunConfirmationVisible.value = false
  await executeRun(true)
}

async function executeRun(rerun: boolean): Promise<void> {
  if (flowRunControlDisabled.value) return

  if (!(await ensureApiReady())) {
    await refreshFlowStages()
    return
  }

  preparingRerun.value = true
  const workspacePath = currentProject.value?.path
  const sessionId = workspaceSession.value.sessionId
  const step = targetStep.value
  const fullFlow = isHomeStage.value
  try {
    await viewer.whenHydrated()
    if (workspacePath !== currentProject.value?.path || !canRunWithViewer()) return

    const eventBeforeStart = latestRuntimeEvent.value
    const result = fullFlow
      ? await runAllFlow({ rerun })
      : await runFlow({
          rerun,
          resetDependents: rerun,
          ...(props.step ? { step: props.step } : {}),
        })
    const started = fullFlow
      ? result?.state === 'queued' || result?.state === 'running'
      : result?.state === StateEnum.Ongoing
    if (
      !started ||
      workspacePath !== currentProject.value?.path ||
      sessionId !== workspaceSession.value.sessionId ||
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
  if (
    !viewer.editOpen.value &&
    !(viewer.open.value && viewer.mode.value === 'edit') &&
    !viewer.dirty.value &&
    !viewer.saving.value
  )
    return true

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
  display: flex;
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
</style>
