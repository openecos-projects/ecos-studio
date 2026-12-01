<template>
  <div class="step-flow-log">
    <FlowLogPanel
      :active-step-name="flowLogStepName"
      :content-by-key="flowLogContentByKey"
      :ensure-content="ensureFlowLogSegmentContentLoaded"
      :error="flowLogError"
      :execution-active="currentWorkspaceFlowExecutionActive"
      :loading="flowLogLoading"
      :selected-node="step"
      :selected-node-pinned="true"
      :segments="flowLogSegments"
    />
  </div>
</template>

<script setup lang="ts">
import FlowLogPanel from '@/components/workbench/FlowLogPanel.vue'
import { useBackendFlowLogs } from '@/composables/useBackendFlowLogs'
import type { DashboardFlowStep } from './flowDashboardData'

defineProps<{ step: DashboardFlowStep }>()
const {
  currentWorkspaceFlowExecutionActive,
  flowLogStepName,
  flowLogContentByKey,
  ensureFlowLogSegmentContentLoaded,
  flowLogError,
  flowLogLoading,
  flowLogSegments,
} = useBackendFlowLogs()
</script>

<style scoped>
.step-flow-log {
  display: flex;
  min-height: 0;
}
.step-flow-log :deep(.flow-log-panel) {
  flex: 1;
  max-height: none;
}
</style>
