<script setup lang="ts">
import { computed } from 'vue'
import { useTuningLabels } from './tuningLabels'
import type { Query, TuningProps } from './tuningModel'

const props = defineProps<TuningProps>()
const emit = defineEmits<{ preview: [changes: Query] }>()
const { t, metric } = useTuningLabels(props)
const presets = computed(() => {
  const catalog = props.report.comparison.catalog
    .filter((m) => m.direction !== 'observe')
    .map((m) => m.metric)
  const pick = (preferred: string, pattern: RegExp) =>
    catalog.includes(preferred) ? preferred : catalog.find((key) => pattern.test(key))
  const timing = pick('sta_setup_wns', /_(wns|tns|slack)$/)
  const area = pick('die_area', /(^|_)area$/)
  const power = pick('power_analysis_computed_total_uw', /power.*_(uw|mw|w)$/)
  const drc = pick('drc_count', /drc.*(count|violations|total)/)
  return [
    { label: t('Close timing', '收敛时序'), objectives: [timing] },
    { label: t('Reduce area', '减小面积'), objectives: [area] },
    { label: t('Reduce power', '降低功耗'), objectives: [power] },
    drc
      ? { label: t('Reduce DRC violations', '减少违例 (DRC)'), objectives: [drc] }
      : { label: t('Balance timing & area', '综合平衡'), objectives: [timing, area] },
  ].filter((preset): preset is { label: string; objectives: string[] } =>
    preset.objectives.every(Boolean),
  )
})
function active(keys: string[]) {
  return JSON.stringify(props.request.objectives) === JSON.stringify(keys)
}
</script>
<template>
  <div v-if="presets.length" class="ea-row qt-presets">
    <strong>{{ t('Goal', '优化目标') }}</strong>
    <button
      v-for="preset in presets"
      :key="preset.label"
      type="button"
      class="ea-btn"
      :aria-pressed="active(preset.objectives)"
      :title="preset.objectives.map(metric).join(' + ')"
      :disabled="pending"
      @click="
        emit('preview', {
          objectives: active(preset.objectives) ? [] : preset.objectives,
        })
      "
    >
      {{ preset.label }}
    </button>
  </div>
</template>
<style scoped>
.qt-presets .ea-btn {
  border-radius: 999px;
  padding: 5px 14px;
}
.qt-presets .ea-btn[aria-pressed='true'] {
  background: var(--accent-soft);
  border-color: var(--accent-color);
  color: var(--accent-ink);
}
</style>
