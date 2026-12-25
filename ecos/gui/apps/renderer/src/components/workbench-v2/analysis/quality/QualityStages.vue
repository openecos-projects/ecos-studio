<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { computed, ref, watch } from 'vue'
import type { QualityAnalysisReport } from '@ecos-studio/shared'
import { analysisLabel } from '../analysisI18n'
import { formatValue as value, type QualityLocale } from './qualityLabels'

const props = defineProps<{
  evidence: QualityAnalysisReport['evidence']
  locale: QualityLocale
}>()
const label = (en: string, zh: string) => (props.locale === 'zh' ? zh : en)
const name = (id: string) => analysisLabel(props.locale === 'zh' ? 'zh-CN' : 'en', id)
const allMetrics = computed(() => {
  const counts = new Map<string, number>()
  for (const step of props.evidence.stages) {
    for (const id of Object.keys(step.metrics)) counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)!)
})
const query = ref('')
const metrics = computed(() => {
  const search = query.value.trim().toLowerCase()
  return allMetrics.value.filter(
    (id) => !search || (id + ' ' + name(id)).toLowerCase().includes(search),
  )
})
const selected = ref('')
watch(
  metrics,
  (keys) => {
    if (!keys.includes(selected.value)) selected.value = keys[0] ?? ''
  },
  { immediate: true },
)
const unit = computed(() => props.evidence.units[selected.value] ?? '')
const steps = computed(() =>
  props.evidence.stages.map((row, i) => ({
    label: stepTitleFor(row.step),
    tool: row.tool,
    index: i,
    amount: row.metrics[selected.value],
  })),
)
const measured = computed(() =>
  steps.value.flatMap((row) =>
    row.amount != null ? [{ ...row, amount: row.amount }] : [],
  ),
)
const points = computed(() => {
  const amounts = measured.value.map((row) => row.amount)
  const low = Math.min(...amounts)
  const high = Math.max(...amounts)
  const range = high - low
  return measured.value.map((row) => ({
    ...row,
    x: steps.value.length === 1 ? 360 : 18 + (684 * row.index) / (steps.value.length - 1),
    y: range > 0 ? 20 + (115 * (high - row.amount)) / range : 78,
  }))
})
const highlighted = ref(0)
watch(
  points,
  (rows) => {
    highlighted.value = rows.at(-1)?.index ?? 0
  },
  { immediate: true },
)
const focus = computed(() => steps.value[highlighted.value])
</script>

<template>
  <section class="ea-card">
    <header class="ea-toolbar">
      <h3>
        {{ label('Measured stage trends', '阶段实测趋势') }} ·
        {{ evidence.stages.length }} {{ label('steps', '步') }}
      </h3>
      <input
        class="ea-search"
        type="search"
        :aria-label="label('Filter metrics', '筛选指标')"
        v-model="query"
        :placeholder="label('Filter by name or metric ID', '按名称或指标 ID 筛选')"
      />
    </header>
    <p v-if="!metrics.length" class="qa-empty">
      {{ label('No measured metrics match this filter.', '没有匹配的实测指标。') }}
    </p>
    <template v-else>
      <div class="ea-toolbar">
        <select
          class="ea-search qa-selector"
          v-model="selected"
          :aria-label="label('Metric', '指标')"
        >
          <option v-for="id of metrics" :key="id" :value="id">{{ name(id) }}</option>
        </select>
        <span class="qa-source">{{ selected }} · {{ unit || '—' }}</span>
      </div>
      <div class="qa-graph">
        <div class="qa-metric" v-if="focus">
          <span class="qa-kicker">{{ highlighted + 1 }} · {{ focus.label }}</span>
          <strong>{{ value(focus.amount, unit) }}</strong>
          <span class="qa-source">{{ focus.tool }}</span>
        </div>
        <svg viewBox="0 0 720 170" role="img" :aria-label="name(selected)">
          <path class="axis" d="M18 20H702M18 78H702M18 135H702" />
          <g v-for="(point, i) in points" :key="point.index">
            <line
              v-if="i > 0 && points[i - 1]?.index === point.index - 1"
              :x1="points[i - 1]!.x"
              :y1="points[i - 1]!.y"
              :x2="point.x"
              :y2="point.y"
            />
            <circle
              :cx="point.x"
              :cy="point.y"
              :r="point.index === highlighted ? 6 : 4"
              @mouseenter="highlighted = point.index"
            >
              <title>{{ point.label }} · {{ value(point.amount, unit) }}</title>
            </circle>
            <text
              v-if="points.length < 20 || point.index === highlighted"
              :x="point.x"
              y="158"
              text-anchor="middle"
            >
              {{ point.index + 1 }}
            </text>
          </g>
        </svg>
      </div>
      <p class="ea-muted">
        {{ label('Steps measured', '有测量的步骤') }} {{ measured.length }} /
        {{ steps.length }} ·
        {{
          label(
            'Gaps indicate missing values. Select a step for the tool and value.',
            '断点表示缺测。选择步骤可查看工具与读数。',
          )
        }}
      </p>
      <div class="ea-scroll">
        <table>
          <thead>
            <tr>
              <th>{{ label('Step', '步骤') }}</th>
              <th>{{ label('Tool', '工具') }}</th>
              <th>{{ name(selected) }} {{ unit }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row of steps"
              :key="row.index"
              :aria-selected="highlighted === row.index"
            >
              <th scope="row">
                <button
                  type="button"
                  class="ea-link"
                  :aria-pressed="highlighted === row.index"
                  @click="highlighted = row.index"
                >
                  {{ row.index + 1 }} · {{ row.label }}
                </button>
              </th>
              <td>{{ row.tool || '—' }}</td>
              <td :title="row.amount?.toString()">{{ value(row.amount) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>

<style scoped>
.qa-graph {
  display: grid;
  grid-template-columns: minmax(125px, 22%) minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  padding: 10px;
  background: var(--bg-tertiary);
  border-radius: 7px;
}
.qa-graph svg {
  width: 100%;
  max-height: 210px;
}
.qa-graph .axis {
  fill: none;
  stroke: var(--border-color);
}
.qa-graph line {
  stroke-width: 2;
  stroke: var(--accent-color);
}
.qa-graph circle {
  fill: var(--accent-color);
  stroke: var(--bg-tertiary);
  stroke-width: 1.5;
}
.qa-graph text {
  font-size: 14px;
  fill: var(--text-secondary);
}
@container analysis (max-width: 625px) {
  .qa-graph {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
