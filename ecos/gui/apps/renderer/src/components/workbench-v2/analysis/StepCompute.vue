<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  buildRuntimeWaterfallModel,
  flowInsightStepTone,
  type StepResourcesModel,
} from '@/components/flow-insights/flowInsightsData'
import FlowTrendChart, {
  type FlowTrendSeries,
} from '@/components/flow-insights/FlowTrendChart.vue'
import { useAnalysisI18n } from './analysisI18n'
import { duration, memory, pct } from './analysisFormat'
const props = defineProps<{ model: StepResourcesModel }>()
const { t, label } = useAnalysisI18n()
const log = ref(false)
const categories = computed(() => props.model.steps.map((s) => label(s.name, s.key)))
const states = computed(() =>
  props.model.steps.map((s) => (s.successful ? 'good' : flowInsightStepTone(s.state))),
)
const series = computed<FlowTrendSeries[]>(() =>
  props.model.rows.map((row) => ({
    ...row,
    label: t(row.id === 'runtime' ? 'runtime' : 'peak'),
    type: row.id === 'runtime' ? 'bar' : 'line',
    yAxisIndex: row.id === 'runtime' ? 0 : 1,
  })),
)
const waterfall = computed<FlowTrendSeries[]>(() => {
  const m = buildRuntimeWaterfallModel(props.model.steps)
  const base = { type: 'bar' as const, stack: 'runtime', unit: 's' }
  return [
    {
      ...base,
      id: 'offset',
      label: t('start'),
      values: m.offsets,
      color: 'transparent',
      hideInLegend: true,
      hideInTooltip: true,
    },
    {
      ...base,
      id: 'done',
      label: t('done'),
      values: m.durations.map((v, i) => (i === m.runningIndex ? null : v)),
    },
    {
      ...base,
      id: 'running',
      label: t('running'),
      values: m.durations.map((v, i) => (i === m.runningIndex ? v : null)),
      animated: true,
      hideInLegend: m.runningIndex < 0,
      hideInTooltip: m.runningIndex < 0,
    },
  ]
})
type SortKey = 'runtimeSeconds' | 'peakMemoryMb'
const sort = ref<SortKey>('runtimeSeconds')
const desc = ref(true)
function order(key: SortKey) {
  desc.value = key !== sort.value || !desc.value
  sort.value = key
}
const sorted = computed(() =>
  [...props.model.steps].sort((a, b) => {
    const x = a[sort.value],
      y = b[sort.value]
    if (x == null || y == null) return Number(x == null) - Number(y == null)
    return desc.value ? y - x : x - y
  }),
)
</script>
<template>
  <section class="ea-card">
    <header class="ea-toolbar">
      <h3>{{ t('compute') }}</h3>
      <label><input type="checkbox" v-model="log" /> {{ t('log') }}</label>
    </header>
    <FlowTrendChart
      :label="t('compute')"
      :categories="categories"
      :series="series"
      :category-states="states"
      :log-axis="log"
      left-unit="s"
      right-unit="MB"
    />
  </section>
  <div class="ea-split">
    <section class="ea-card">
      <h3>{{ t('waterfall') }}</h3>
      <FlowTrendChart
        :label="t('waterfall')"
        :categories="categories"
        :series="waterfall"
        :category-states="states"
        left-unit="s"
      />
    </section>
    <section class="ea-card">
      <div class="ea-scroll">
        <table>
          <thead>
            <tr>
              <th>{{ t('step') }}</th>
              <th>{{ t('tool') }}</th>
              <th>
                <button type="button" class="ea-link" @click="order('runtimeSeconds')">
                  {{ t('runtime') }}
                  {{ sort === 'runtimeSeconds' ? (desc ? '↓' : '↑') : '' }}
                </button>
              </th>
              <th>{{ t('share') }}</th>
              <th>
                <button type="button" class="ea-link" @click="order('peakMemoryMb')">
                  {{ t('peak') }} {{ sort === 'peakMemoryMb' ? (desc ? '↓' : '↑') : '' }}
                </button>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="s in sorted" :key="s.name">
              <td>{{ label(s.name) }}</td>
              <td>{{ s.tool }}</td>
              <td>{{ duration(s.runtimeSeconds) }}</td>
              <td>
                {{
                  pct(
                    s.runtimeSeconds == null || !model.totalRuntimeSeconds
                      ? null
                      : (s.runtimeSeconds * 100) / model.totalRuntimeSeconds,
                  )
                }}
              </td>
              <td>{{ memory(s.peakMemoryMb) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>
