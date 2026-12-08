<script setup lang="ts">
import { computed } from 'vue'
import type { PowerSummaryModel } from '@/components/flow-insights/powerSummary'
import { buildPowerBreakdown } from './engineeringAnalysisModels'
import { useWorkbenchI18n } from './workbenchV2I18n'
const props = defineProps<{ summary: PowerSummaryModel | null }>()
const { w, label } = useWorkbenchI18n()
const model = computed(() => buildPowerBreakdown(props.summary))
</script>
<template>
  <section v-if="model" class="tech-card wb-card wb-stack tabular-nums">
    <h3>{{ w('total') }} · {{ model.totalUw.toPrecision(4) }} µW</h3>
    <div class="power-bar" aria-hidden="true">
      <span
        v-for="part in model.parts"
        :key="part.id"
        :data-kind="part.id"
        :style="{ width: `${part.percent}%` }"
      />
    </div>
    <table class="wb-table">
      <tbody>
        <tr v-for="part in model.parts" :key="part.id">
          <th scope="row">{{ w(part.id) }}</th>
          <td>{{ part.powerUw.toPrecision(4) }} µW</td>
          <td>{{ part.percent.toFixed(1) }}%</td>
        </tr>
        <tr v-if="summary?.dynamicUw != null">
          <th scope="row">{{ label('Dynamic', '动态功耗') }}</th>
          <td>{{ summary.dynamicUw.toPrecision(4) }} µW</td>
          <td>—</td>
        </tr>
      </tbody>
    </table>
  </section>
</template>
<style scoped>
.power-bar {
  display: flex;
  height: 10px;
  background: var(--bg-tertiary);
  border-radius: 4px;
  overflow: hidden;
}
.power-bar [data-kind='internal'] {
  background: var(--accent-color);
}
.power-bar [data-kind='switching'] {
  background: var(--success-color);
}
.power-bar [data-kind='leakage'] {
  background: var(--warning-color);
}
</style>
