<template>
  <div class="flow-overview" role="group" :aria-label="t('flowKpiOverview')">
    <button
      v-for="item in items"
      :key="item.id"
      type="button"
      class="flow-kpi"
      :class="{
        'qor-card': item.id === 'qor',
        'flow-status-card': item.id === 'checklist',
      }"
      :data-tone="item.tone"
      :title="`${t(item.label)} · ${displayValue(item)}`"
      @click="$emit('open', item.target)"
    >
      <span>{{ t(item.label) }}</span>
      <strong
        >{{ displayValue(item) }}
        <small v-if="item.badge">{{ t(item.badge) }}</small></strong
      >
    </button>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from '@/i18n'
import type { FlowKpi, FlowKpiTarget } from './flowKpiData'

defineProps<{ items: FlowKpi[] }>()
defineEmits<{ open: [target: FlowKpiTarget] }>()
const { t } = useI18n()

function displayValue(item: FlowKpi): string {
  return item.valueLabel ? t(item.valueLabel) : item.value
}
</script>

<style scoped>
.flow-overview {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 121px), 1fr));
  flex: 0 0 auto;
  gap: 4px;
  padding: 4px 8px;
  background: var(--bg-secondary);
  border-bottom: 1px solid var(--border-color);
}
.flow-kpi {
  display: grid;
  align-content: center;
  gap: 3px;
  min-width: 0;
  min-height: 44px;
  padding: 3px 8px;
  text-align: left;
  background: var(--bg-secondary);
  color: var(--text-primary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  cursor: pointer;
}
.flow-kpi:hover,
.flow-kpi:focus-visible {
  border-color: var(--accent-color);
}
.flow-kpi span,
.flow-kpi strong {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.flow-kpi span,
.flow-kpi small {
  font-size: 10px;
}
.flow-kpi span {
  color: var(--text-secondary);
}
.flow-kpi strong {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.flow-kpi small {
  border: 1px solid currentColor;
  border-radius: 8px;
  padding-inline: 3px;
}
[data-tone='green'] strong {
  color: var(--success-color);
}
[data-tone='yellow'] strong,
[data-tone='orange'] strong {
  color: var(--warn-color);
}
[data-tone='red'] strong {
  color: var(--danger-color);
}
</style>
