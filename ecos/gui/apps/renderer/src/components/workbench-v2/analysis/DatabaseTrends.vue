<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type {
  DbTrendModel,
  DbTrendMetricRow,
} from '@/components/flow-insights/flowInsightsData'
import FlowTrendChart, {
  type FlowTrendSeries,
} from '@/components/flow-insights/FlowTrendChart.vue'
import { useAnalysisI18n } from './analysisI18n'
import type { ConvergenceProps } from './analysisTypes'
import { num, unit } from './analysisFormat'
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
const categories = computed(() =>
  props.model.steps.map((s, i) => `#${i + 1} ${label(s.name)}`),
)
const presets = ['all', 'utilArea', 'cells', 'wires'] as const
function priority(id: string) {
  return id === 'instance_count' ? 0 : id === 'instance_area' ? 1 : 2
}
const rows = computed(() =>
  props.model.rows
    .filter((row) => {
      const group = /wire|via/.test(row.id)
        ? 'wires'
        : /area|utilization|occupancy/.test(row.id)
          ? 'utilArea'
          : 'cells'
      return (
        (preset.value === 'all' || preset.value === group) &&
        (!changed.value || row.deltas.some((d) => d != null && d !== 0))
      )
    })
    .sort((a, b) => priority(a.id) - priority(b.id)),
)
const legend = {
  neutral: ['Δ', 'trendChange'],
  improvement: ['✓', 'trendImprovement'],
  regression: ['!', 'trendRegression'],
  structural: ['▮', 'trendStructural'],
  interval: ['↔', 'trendInterval'],
  missing: ['—', 'trendMissing'],
} as const

function value(v: number | null, u: string) {
  return v != null && u === 'ratio' ? unit(v * 100, '%', 4) : num(v)
}

function trendCells(row: DbTrendMetricRow) {
  let previous = -1
  return row.values.map((v, i) => {
    const from = previous
    if (v != null) previous = i
    const delta = row.deltas[i]
    const current = value(v, row.unit)
    const step = categories.value[i]
    if (v == null || from < 0 || !delta) {
      return { current, title: step + ' · ' + current }
    }
    // A gap tells us the net change, but cannot identify which step caused it.
    const kind = from === i - 1 ? row.deltaStates[i] : 'interval'
    const [symbol, key] = legend[kind]
    const amount =
      row.unit === 'ratio'
        ? num(delta * 100, 4) + ' ' + t('percentagePoints')
        : num(delta)
    const signed = (delta > 0 ? '+' : '') + amount
    const baseline = value(row.values[from], row.unit)
    const title = [
      categories.value[from] + ' → ' + step,
      baseline + ' → ' + current,
      t(key) + ' ' + signed,
    ].join('\n')
    const marker = kind === 'interval' ? `#${from + 1} ↔ #${i + 1}` : symbol
    return { current, title, kind, change: marker + ' ' + signed }
  })
}
const matrix = computed(() => rows.value.map((row) => ({ row, cells: trendCells(row) })))
const columns = computed(() =>
  categories.value
    .map((name, i) => ({ name, i }))
    .filter(
      ({ i }) => !changed.value || matrix.value.some(({ cells }) => cells[i].change),
    ),
)
function chartUnit(u: string) {
  return (
    (
      { ratio: '%', um2: 'µm²', 'um^2': 'µm²', um: 'µm', count: t('count') } as Record<
        string,
        string
      >
    )[u] ?? u
  )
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
    // ECharts extends a step line horizontally into the next missing sample.
    step: row.values.includes(null) ? undefined : 'end',
    label: label(row.id, row.label),
    values: row.values.map((v) => (v != null && row.unit === 'ratio' ? v * 100 : v)),
    unit: chartUnit(row.unit),
    yAxisIndex: chartUnit(row.unit) === units.value[0] ? 0 : 1,
    polarity: row.polarity,
    deltaStates: row.deltaStates,
    deltas: row.deltas.map((v) => (v != null && row.unit === 'ratio' ? v * 100 : v)),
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
            <th v-for="{ name, i } in columns" :key="i" :title="model.steps[i].name">
              {{ name }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="{ row: r, cells } in matrix" :key="r.id">
            <th>
              <button class="ea-link" type="button" @click="active = [r.id]">
                {{ label(r.id, r.label) }} · {{ chartUnit(r.unit) }}
              </button>
            </th>
            <td
              v-for="{ i } in columns"
              :key="i"
              :data-change="cells[i].kind"
              :title="cells[i].title"
            >
              {{ cells[i].current }}
              <small v-if="cells[i].change">{{ cells[i].change }}</small>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <span class="ea-muted" v-else>{{ t('none') }}</span>
    <div v-if="rows.length" class="ea-row ea-muted">
      <span v-for="([symbol, key], kind) in legend" :key="kind" :data-change="kind">
        <b>{{ symbol }}</b> {{ t(key) }}
      </span>
    </div>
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
      :numbered-axis="categories.length > 8"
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
      :numbered-axis="categories.length > 8"
      :series="classes"
      :left-unit="classes[0].unit"
    />
    <span v-else class="ea-muted">{{ t('empty') }}</span>
  </details>
</template>

<style scoped>
[data-change] {
  --change-color: var(--accent-color);
}
[data-change='improvement'] {
  --change-color: var(--success-color);
}
[data-change='regression'] {
  --change-color: var(--error-color);
}
[data-change='structural'] {
  --change-color: var(--warning-color);
}
[data-change='interval'],
[data-change='missing'] {
  --change-color: var(--text-secondary);
}
td[data-change] {
  background: color-mix(in srgb, var(--change-color) 10%, transparent);
}
[data-change] :is(b, small) {
  color: var(--change-color);
  font-size: 11px;
  font-weight: 600;
}
small {
  display: block;
}
</style>
