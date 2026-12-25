<template>
  <Dialog
    :visible="true"
    modal
    maximizable
    :header="ui('{0} — Log', step.label)"
    :style="{ width: 'min(1100px, calc(100vw - 32px))' }"
    :draggable="false"
    @update:visible="$emit('close')"
  >
    <div class="step-log-dialog">
      <FlowLogPanel v-bind="log" :selected-node="step" selected-node-pinned />
    </div>
  </Dialog>
</template>

<script setup lang="ts">
import { ui } from '@/i18n/messages'

import Dialog from 'primevue/dialog'
import FlowLogPanel from '@/components/workbench/FlowLogPanel.vue'
import type { FlowLogViewProps } from '@/composables/useBackendFlowLogs'
import type { DashboardFlowStep } from './flowDashboardData'

defineProps<{ step: DashboardFlowStep; log: FlowLogViewProps }>()
defineEmits<{ close: [] }>()
</script>

<style scoped>
.step-log-dialog {
  display: flex;
  height: min(65vh, 640px);
  min-height: 200px;
}
.step-log-dialog :deep(.flow-log-panel) {
  flex: 1;
  max-height: none;
}
</style>
