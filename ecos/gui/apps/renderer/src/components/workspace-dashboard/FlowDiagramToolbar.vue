<template>
  <header class="flow-header is-minimal">
    <label>
      <input
        type="range"
        :value="zoom"
        :min="minimumZoom"
        :max="FLOW_ZOOM.max"
        :step="FLOW_ZOOM.step"
        :aria-label="t('flowZoomSlider')"
        :aria-valuetext="`${Math.round(zoom * 100)}%`"
        @input="$emit('zoom', Number(($event.target as HTMLInputElement).value))"
      />
    </label>
    <button
      class="flow-tool"
      type="button"
      :aria-label="t('flowZoomOut')"
      @click="$emit('zoom', zoom - FLOW_ZOOM.step)"
    >
      −
    </button>
    <button
      class="flow-tool flow-zoom-reset"
      type="button"
      :title="t('flowZoomReset')"
      :aria-label="t('flowZoomReset')"
      @click="$emit('zoom', 1)"
    >
      {{ Math.round(zoom * 100) }}%
    </button>
    <button
      class="flow-tool"
      type="button"
      :aria-label="t('flowZoomIn')"
      @click="$emit('zoom', zoom + FLOW_ZOOM.step)"
    >
      +
    </button>
    <button
      type="button"
      class="flow-fit"
      :aria-label="t('flowFit')"
      :title="t('flowFit')"
      @click="$emit('fit')"
    >
      <i class="ri-aspect-ratio-line" aria-hidden="true" />
    </button>
  </header>
</template>

<script setup lang="ts">
import { useI18n } from '@/i18n'
import { FLOW_ZOOM } from './useCenteredFlowViewport'

defineProps<{
  zoom: number
  minimumZoom: number
}>()
defineEmits<{ zoom: [value: number]; fit: [] }>()
const { t } = useI18n()
</script>

<style scoped>
.flow-fit {
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  width: 25px;
  height: 25px;
}

.flow-fit:focus-visible {
  outline: 2px solid var(--accent-color);
}
.flow-header {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 6px;
  min-height: 33px;
}
.flow-header.is-minimal {
  position: absolute;
  right: 14px;
  bottom: 12px;
  z-index: 6;
  justify-content: flex-end;
  flex-wrap: nowrap;
  padding: 4px 8px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-secondary);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.14);
}
label {
  display: flex;
  gap: 4px;
  font-size: 10px;
  color: var(--text-secondary);
  align-items: center;
}
input[type='range'] {
  width: 88px;
  accent-color: var(--accent-color);
}
.flow-zoom-reset {
  min-width: 42px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.flow-tool {
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  min-height: 25px;
  padding-inline: 5px;
  white-space: nowrap;
  cursor: pointer;
}
</style>
