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
  <button
    v-if="baselines.length"
    type="button"
    class="viewer-compare-button"
    :title="t('chipViewerCompareLayout')"
    :aria-label="t('chipViewerCompareLayout')"
    :disabled="comparing || disabled"
    @click="openPicker"
  >
    <i class="ri-contrast-2-line" aria-hidden="true" />
  </button>
  <Dialog
    v-model:visible="pickerVisible"
    modal
    :header="t('chipViewerCompareLayout')"
    :draggable="false"
  >
    <label class="viewer-baseline">
      {{ t('chipViewerBaselineStep') }}
      <select v-model="baselineStep">
        <option v-for="baseline in baselines" :key="baseline.step" :value="baseline.step">
          {{ baseline.label }}
        </option>
      </select>
    </label>
    <template #footer>
      <Button
        :label="t('chipViewerCompareLayout')"
        :disabled="!baselineStep || comparing"
        :loading="comparing"
        @click="compare"
      />
    </template>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import Button from 'primevue/button'
import Dialog from 'primevue/dialog'
import { sameFlowStepName } from '@/api/type'
import { useChipViewerBridge } from '@/composables/useChipViewerBridge'
import { useI18n } from '@/i18n'

const props = defineProps<{
  workspacePath: string
  step: string
  options?: Array<{ step: string; label: string }>
  disabled?: boolean
}>()
const emit = defineEmits<{ 'compare-error': [] }>()
const { t } = useI18n()
const viewer = useChipViewerBridge(
  () => props.workspacePath,
  () => props.step,
)
const baselines = computed(() =>
  (props.options ?? []).filter((option) => !sameFlowStepName(option.step, props.step)),
)
const pickerVisible = ref(false)
const baselineStep = ref('')
const comparing = ref(false)

const selectionLabel = computed(() => {
  const selection = viewer.selection.value
  if (!viewer.open.value || !selection) return ''
  const name = selection.instanceName || selection.netName || selection.pinName
  if (name) return t('chipViewerSelected', { name })
  if (selection.shapeId !== null)
    return t('chipViewerSelectedShape', { id: selection.shapeId })
  return ''
})

watch(
  () => [props.workspacePath, props.step],
  () => {
    pickerVisible.value = false
    baselineStep.value = ''
  },
)
watch(baselines, (options) => {
  if (!options.some((option) => option.step === baselineStep.value)) {
    baselineStep.value = options[0]?.step ?? ''
  }
  if (!options.length) pickerVisible.value = false
})

function openPicker(): void {
  baselineStep.value = baselines.value[0]?.step ?? ''
  pickerVisible.value = true
}

async function compare(): Promise<void> {
  if (!baselineStep.value || comparing.value) return
  comparing.value = true
  try {
    await viewer.compareLayout({
      workspacePath: props.workspacePath,
      step: props.step,
      baselineStep: baselineStep.value,
    })
    pickerVisible.value = false
  } catch {
    emit('compare-error')
  } finally {
    comparing.value = false
  }
}
</script>

<style scoped>
.viewer-selection {
  color: var(--text-secondary);
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.viewer-compare-button {
  display: inline-grid;
  place-items: center;
  padding: 4px;
  color: var(--text-secondary);
  border: 1px solid var(--border-color);
  border-radius: 4px;
}

.viewer-compare-button:hover:not(:disabled) {
  color: var(--accent-color);
  border-color: var(--accent-color);
}

.viewer-baseline {
  display: grid;
  gap: 8px;
}

.viewer-baseline select {
  padding: 6px;
  color: var(--text-primary);
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 4px;
}
</style>
