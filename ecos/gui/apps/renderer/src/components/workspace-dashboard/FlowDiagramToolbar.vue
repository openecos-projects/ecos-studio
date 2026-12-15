<template>
  <header class="flow-header" :class="{ 'is-minimal': minimalToolbar }">
    <h2 v-if="!minimalToolbar">
      <i class="ri-node-tree" aria-hidden="true" /> {{ t('flowWorkbenchTitle') }}
    </h2>
    <label
      ><span v-if="!minimalToolbar">{{ t('flowZoom') }}</span>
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
    <FlowRunControl v-if="!minimalToolbar" />
    <ReplayControl v-if="!minimalToolbar" />
    <button
      type="button"
      class="flow-fit"
      :aria-label="t('flowFit')"
      :title="t('flowFit')"
      @click="$emit('fit')"
    >
      <i class="ri-aspect-ratio-line" aria-hidden="true" />
    </button>
    <button
      v-if="!minimalToolbar"
      class="flow-tool"
      type="button"
      @click="openStepConfigDialog()"
    >
      {{ t('flowConfig') }}
    </button>
    <button
      v-if="!minimalToolbar"
      class="flow-tool"
      type="button"
      :aria-pressed="Boolean(liveLogOpen)"
      @click="$emit('toggle-log')"
    >
      {{ t('flowLiveLog') }}
    </button>
  </header>
</template>

<script setup lang="ts">
import { useI18n } from '@/i18n'
import { openStepConfigDialog } from '@/composables/stepConfigDialogState'
import FlowRunControl from '@/components/workbench/FlowRunControl.vue'
import ReplayControl from '@/components/workbench/ReplayControl.vue'

import { FLOW_ZOOM } from './useCenteredFlowViewport'

withDefaults(
  defineProps<{
    zoom: number
    minimumZoom: number
    liveLogOpen?: boolean
    minimalToolbar?: boolean
  }>(),
  { minimalToolbar: false },
)
defineEmits<{ zoom: [value: number]; fit: []; 'toggle-log': [] }>()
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
  flex-wrap: wrap;
  gap: 6px;
  border-bottom: 1px solid var(--border-color);
  padding: 5px 9px;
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
h2 {
  font-size: 12px;
  margin: 0;
  color: var(--text-primary);
}
h2 i {
  color: var(--accent-color);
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
.flow-tool[aria-pressed='true'] {
  color: var(--accent-color);
  border-color: var(--accent-color);
}
.flow-header h2 {
  flex: 1;
}
</style>
