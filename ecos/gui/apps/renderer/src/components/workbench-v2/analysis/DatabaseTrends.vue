<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type {
  DbTrendModel,
  DbTrendMetricRow,
} from '@/components/flow-insights/flowInsightsData'
import {
  metricHeatLevel,
  flowInsightStepTone,
} from '@/components/flow-insights/flowInsightsData'
import FlowTrendChart, {
  type FlowTrendSeries,
} from '@/components/flow-insights/FlowTrendChart.vue'
import { useAnalysisI18n } from './analysisI18n'
import type { ConvergenceProps } from './analysisTypes'
import { num, pct } from './analysisFormat'
import AnalysisSubTabs from './AnalysisSubTabs.vue'
const props = defineProps<{
  model: DbTrendModel
  composition: ConvergenceProps['instanceComposition']
}>()
const { t, label } = useAnalysisI18n()
const preset = ref('all')
const changed = ref(false)
const active = ref<string[]>([])
const field = ref<'num' | 'area'>('num')
const categories = computed(() => props.model.steps.map((s) => label(s.name, s.key)))
const states = computed(() =>
  props.model.steps.map((s) => (s.successful ? 'good' : flowInsightStepTone(s.state))),
)
const presets = ['all', 'utilArea', 'cells', 'wires'] as const
const rows = computed(() =>
  props.model.rows.filter((row) => {
    const group = /wire|via/.test(row.id)
      ? 'wires'
      : /area|utilization/.test(row.id)
        ? 'utilArea'
        : 'cells'
    return (
      (preset.value === 'all' || preset.value === group) &&
      (!changed.value || row.deltas.some((d) => d != null && d !== 0))
    )
  }),
)
const markers = {
  improvement: '▲',
  regression: '▼',
  structural: '▮',
  neutral: '',
  missing: '',
}
function value(v: number | null, u: string) {
  return v != null && u === 'ratio' ? pct(v * 100) : num(v)
}
function chartUnit(u: string) {
  return (
    ({ ratio: '%', um2: 'µm²', um: 'µm', count: t('count') } as Record<string, string>)[
      u
    ] ?? u
  )
}
function heat(row: DbTrendMetricRow, i: number) {
  const level = metricHeatLevel(row.values, row.values[i])
  if (row.deltaStates[i] === 'structural') return 'var(--warn-bg)'
  return level == null
    ? ''
    : 'color-mix(in srgb,var(--accent-color) ' + level * 20 + '%,transparent)'
}
watch(
  rows,
  (list) => {
    const measured = list.filter((row) => row.values.some((v) => v != null))
    const available = measured.filter((row) => active.value.includes(row.id))
    active.value = (available.length ? available : measured.slice(0, 2)).map(
      (row) => row.id,
    )
  },
  { immediate: true },
)
const plotted = computed(() => rows.value.filter((row) => active.value.includes(row.id)))
const units = computed(() => [
  ...new Set(plotted.value.map((row) => chartUnit(row.unit))),
])
function toggle(row: DbTrendMetricRow) {
  if (active.value.includes(row.id)) {
    if (active.value.length > 1) active.value = active.value.filter((id) => id !== row.id)
  } else {
    // A chart has two axes. Replace the second unit when selecting a third.
    if (units.value.length === 2 && !units.value.includes(chartUnit(row.unit))) {
      active.value = plotted.value
        .filter((r) => chartUnit(r.unit) === units.value[0])
        .map((r) => r.id)
    }
    active.value.push(row.id)
  }
}
const series = computed<FlowTrendSeries[]>(() =>
  plotted.value.map((row) => ({
    id: row.id,
    type: 'line',
    label: label(row.id, row.label),
    values: row.values.map((v) => (v != null && row.unit === 'ratio' ? v * 100 : v)),
    unit: chartUnit(row.unit),
    yAxisIndex: chartUnit(row.unit) === units.value[0] ? 0 : 1,
    polarity: row.polarity,
    deltaStates: row.deltaStates,
    deltas: row.deltas,
  })),
)
const compositionModel = computed(() => {
  const c = props.composition
  return c && ('classes' in c ? c : c[field.value])
})
const classes = computed<FlowTrendSeries[]>(() => {
  const c = compositionModel.value
  if (!c) return []
  return c.classes
    .filter((item) => item.values.some((v) => v != null && v > 0))
    .map((item) => ({
      id: item.id,
      label: label(item.id, item.label),
      type: 'bar',
      values: item.values.map((v) => v ?? null),
      unit: c.field === 'area' ? 'µm²' : t('count'),
    }))
})
</script>
<template>
  <section class="ea-card">
    <header class="ea-toolbar">
      <AnalysisSubTabs
        v-model="preset"
        :options="presets.map((id) => ({ id, label: t(id) }))"
      />
      <label><input type="checkbox" v-model="changed" /> {{ t('changed') }}</label>
    </header>
    <div v-if="rows.length" class="ea-scroll">
      <table>
        <thead>
          <tr>
            <th>{{ t('metric') }} × {{ t('step') }}</th>
            <th v-for="(step, i) in categories" :key="i">{{ step }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in rows" :key="r.id">
            <th>
              <button class="ea-link" type="button" @click="active = [r.id]">
                {{ label(r.id, r.label) }} · {{ chartUnit(r.unit) }}
              </button>
            </th>
            <td
              v-for="(v, i) in r.values"
              :key="i"
              :style="{ background: heat(r, i) }"
              :title="r.deltas[i] != null ? 'Δ ' + value(r.deltas[i], r.unit) : ''"
            >
              <span
                class="ea-value"
                :data-tone="
                  r.deltaStates[i] === 'improvement'
                    ? 'good'
                    : r.deltaStates[i] === 'regression'
                      ? 'bad'
                      : 'warn'
                "
                >{{ markers[r.deltaStates[i]] }}</span
              >
              {{ value(v, r.unit) }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <span class="ea-muted" v-else>{{ t('none') }}</span>
    <span class="ea-muted">{{ t('legend') }}</span>
  </section>
  <section class="ea-card" v-if="series.length">
    <h3>{{ t('trend') }}</h3>
    <div class="ea-row">
      <button
        v-for="r in rows"
        :key="r.id"
        class="ea-btn"
        type="button"
        :aria-pressed="active.includes(r.id)"
        @click="toggle(r)"
      >
        {{ label(r.id, r.label) }}
      </button>
    </div>
    <FlowTrendChart
      :label="t('trend')"
      :categories="categories"
      :category-states="states"
      :series="series"
      :left-unit="units[0]"
      :right-unit="units[1]"
    />
  </section>
  <details class="ea-card" v-if="composition">
    <summary>{{ t('classes') }}</summary>
    <div class="ea-toolbar">
      <AnalysisSubTabs
        v-if="!('classes' in composition)"
        v-model="field"
        :options="[
          { id: 'num', label: t('count') },
          { id: 'area', label: t('area') },
        ]"
      />
      <span class="ea-muted">{{ t('subset') }}</span>
    </div>
    <FlowTrendChart
      v-if="classes.length"
      :label="t('classes')"
      :categories="categories"
      :category-states="states"
      :series="classes"
      :left-unit="classes[0].unit"
    />
    <span v-else class="ea-muted">{{ t('empty') }}</span>
  </details>
</template>
