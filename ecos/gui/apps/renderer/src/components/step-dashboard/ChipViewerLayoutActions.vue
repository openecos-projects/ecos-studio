<template>
  <span
    v-if="selectionLabel"
    class="viewer-selection"
    role="status"
    :title="selectionLabel"
  >
    <i class="ri-focus-3-line" aria-hidden="true" />
    {{ selectionLabel }}
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useChipViewerBridge } from '@/composables/useChipViewerBridge'
import { useI18n } from '@/i18n'

const props = defineProps<{
  workspacePath: string
  step: string
}>()
const { t } = useI18n()
const viewer = useChipViewerBridge(
  () => props.workspacePath,
  () => props.step,
)

const selectionLabel = computed(() => {
  const selection = viewer.selection.value
  if (!viewer.open.value || !selection) return ''
  const name = selection.instanceName || selection.netName || selection.pinName
  if (name) return t('chipViewerSelected', { name })
  if (selection.shapeId !== null)
    return t('chipViewerSelectedShape', { id: selection.shapeId })
  return ''
})
</script>

<style scoped>
.viewer-selection {
  color: var(--text-secondary);
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
