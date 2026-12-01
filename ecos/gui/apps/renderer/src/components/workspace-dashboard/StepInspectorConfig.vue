<template>
  <p v-if="error" class="config-message" role="alert">{{ error }}</p>
  <p v-else-if="loading" class="config-message" role="status">Loading configuration…</p>
  <StepConfigPanel v-else-if="config" :step="config.step" :tool="config.tool" />
  <p v-else class="config-message">No editable configuration for this step.</p>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import StepConfigPanel from '@/components/StepConfigPanel.vue'
import {
  useWorkspaceStepConfigCatalog,
  workspaceStepConfigTarget,
} from '@/composables/useWorkspaceStepConfigCatalog'

const props = defineProps<{ stepPath: string }>()
const { configurableSteps, loading, error } = useWorkspaceStepConfigCatalog()
const config = computed(() => {
  const target = workspaceStepConfigTarget(props.stepPath)
  return configurableSteps.value.find(
    (entry) => entry.step === target && entry.parameterCount > 0,
  )
})
</script>

<style scoped>
.config-message {
  margin: 0;
  padding: 12px;
  color: var(--text-secondary);
}
</style>
