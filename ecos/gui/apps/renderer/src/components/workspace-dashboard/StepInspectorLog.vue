<template>
  <StepFlowLog v-if="step.status === 'running'" :step="step" class="inspector-flow-log" />
  <div v-else-if="detailLoading" class="log-message" role="status">Loading log…</div>
  <div v-else-if="artifactId && !error" class="inspector-artifact-log">
    <div class="log-actions">
      <button type="button" :disabled="!text" @click="void copyLog()">Copy log</button>
      <span role="status">{{ copyStatus }}</span>
    </div>
    <FlowLogCodeViewer :content="text ?? ''" :loading="loading" />
  </div>
  <StepFlowLog v-else :step="step" class="inspector-flow-log" />
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type {
  BackendWorkspaceStepDetailRequest,
  WorkspaceArtifactDescriptor,
} from '@ecos-studio/shared'
import FlowLogCodeViewer from '@/components/FlowLogCodeViewer.vue'
import { copyFlowLogText } from '@/components/flowLogCopy'
import StepFlowLog from './StepFlowLog.vue'
import { useStepInspectorArtifactText } from './useStepInspectorArtifactText'
import type { DashboardFlowStep } from './flowDashboardData'

const props = defineProps<{
  step: DashboardFlowStep
  request: BackendWorkspaceStepDetailRequest | null
  artifacts?: WorkspaceArtifactDescriptor[]
  detailLoading: boolean
}>()

const artifactId = computed(() =>
  props.step.status === 'running'
    ? undefined
    : props.artifacts?.find(
        (artifact) =>
          artifact.availability === 'available' &&
          ['log', 'step_log'].includes(artifact.kind),
      )?.artifactId,
)
const { text, loading, error } = useStepInspectorArtifactText(
  () => props.request,
  () => artifactId.value,
)
const copyStatus = ref('')

async function copyLog(): Promise<void> {
  if (!text.value) return
  const result = await copyFlowLogText(text.value)
  copyStatus.value = result.ok ? 'Copied' : 'Copy failed'
}
</script>

<style scoped>
.inspector-artifact-log {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.inspector-flow-log {
  height: 100%;
}
.log-actions,
.log-message {
  padding: 8px 12px;
  color: var(--text-secondary);
}
.log-actions button {
  margin-inline-end: 8px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-primary);
  color: var(--text-primary);
  padding: 4px 7px;
  cursor: pointer;
}
.log-actions button:disabled {
  opacity: 0.55;
  cursor: default;
}
</style>
