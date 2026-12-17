<script setup lang="ts">
import { computed, watch } from 'vue'
import type { AiRepairFieldSpec } from '@ecos/ai-core'
import { AiFailureTriageCard, AiStepDiagnosticCard } from '@ecos/ai-ui'
import '@ecos/ai-ui/styles/tokens.css'
import type { FlowStepSummary } from '@ecos-studio/shared'
import { useCopilotStore } from '@/stores/copilotStore'
import type { StepDashboardData } from '@/composables/stepDashboardSnapshot'
import { useWorkbenchLogView } from '../workbench-v2/useWorkbenchLogView'
import { useCopilotActions } from '../copilot/useCopilotActions'
import { buildStepAiDiagnosis } from './stepAiDiagnosis'

const props = defineProps<{
  stepId: string
  state: 'failed' | 'blocked' | 'warning'
  workspacePath?: string
  step?: FlowStepSummary
  data?: StepDashboardData | null
  params?: unknown
}>()
const store = useCopilotStore()
const workspace = computed(() => props.workspacePath)
const { dispatch, actionError } = useCopilotActions(() => workspace.value)
const { logText, loadFailedLog, flowLogView } = useWorkbenchLogView(
  workspace,
  computed(() => props.stepId),
)
watch([workspace, () => props.stepId], () => void store.loadDiagnosisPriors(), {
  immediate: true,
})
watch(
  [() => props.stepId, () => flowLogView.value.segments],
  () => loadFailedLog(props.stepId),
  { immediate: true },
)
const result = computed(() =>
  buildStepAiDiagnosis({
    ...props,
    logExcerpt: logText(props.stepId),
    priors: store.priors,
    experienceMode: store.experienceMode,
  }),
)
function ask(prompt: string) {
  store.openWithPrompt(prompt, props.workspacePath)
}
function preview({
  fields,
  rerunFromStep,
}: {
  fields: AiRepairFieldSpec[]
  rerunFromStep?: string | null
}) {
  void dispatch({
    kind: 'fork_and_run',
    id: 'preview',
    label: '修复预览',
    stepId: rerunFromStep ?? props.stepId,
    sets: fields.map((f) => f.key + '=' + f.recommendedValue),
  })
}
</script>

<template>
  <div class="step-diagnosis">
    <AiFailureTriageCard
      v-if="result.triage"
      :triage="result.triage"
      @ask-ai="ask"
      @action="dispatch"
      @apply-repair="preview"
    />
    <AiStepDiagnosticCard
      v-else
      :diagnostic="result.diagnostic"
      @ask-ai="ask"
      @action="dispatch"
      @apply-repair="preview"
    />
    <p v-if="actionError" role="alert">{{ actionError }}</p>
  </div>
</template>
