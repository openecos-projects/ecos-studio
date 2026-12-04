<template>
  <div class="backend-live-log-dock">
    <FlowLogPanel v-bind="props" :selected-node="null" />
  </div>
</template>

<script setup lang="ts">
import type { FlowLogViewProps } from '@/composables/useBackendFlowLogs'
import FlowLogPanel from './FlowLogPanel.vue'

const props = defineProps<FlowLogViewProps & { inline?: boolean }>()
</script>

<style scoped>
.backend-live-log-dock {
  display: flex;
  min-width: 0;
}
.backend-live-log-dock :deep(.flow-log-panel) {
  flex: 1;
  height: min(32vh, 300px);
  min-height: 150px;
}
.backend-live-log-dock :deep(.flow-log-panel.is-collapsed) {
  height: auto;
  min-height: 0;
}
</style>
