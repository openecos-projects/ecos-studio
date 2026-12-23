<script setup lang="ts">
import { computed, ref } from 'vue'
import { formatValue, qualityTone } from '../qualityLabels'
import type { TuningProps } from './tuningModel'
import { displayMetrics, useTuningLabels } from './tuningLabels'

const props = defineProps<Pick<TuningProps, 'report' | 'locale'>>()
const { t, term, metric, value } = useTuningLabels(props)
const comparison = computed(() => props.report.comparison)
const workspaces = computed(
  () => new Map(props.report.history.workspaces.map((w) => [w.workspaceId, w])),
)
const search = ref('')
const deltas = computed(() => {
  const text = search.value.trim().toLowerCase()
  return displayMetrics(comparison.value, comparison.value.deltas).filter((d) =>
    (d.metric + ' ' + metric(d.metric)).toLowerCase().includes(text),
  )
})
const changedCorner = computed(() =>
  comparison.value.deltas.some(
    (d) => d.baselineCorner && d.currentCorner && d.baselineCorner !== d.currentCorner,
  ),
)

function signed(n: number | null) {
  return (n != null && n > 0 ? '+' : '') + formatValue(n)
}
</script>

<template>
  <section v-if="comparison.baselineId" class="ea-card">
    <header class="ea-toolbar">
      <h3>
        {{ t('Measured changes', '实测变化') }} · {{ comparison.baselineId }}
        <template v-if="workspaces.has(comparison.baselineId)">
          · r{{ workspaces.get(comparison.baselineId)?.workspaceRevision }}</template
        >
        → {{ report.workspaceId }} · r{{ report.workspaceRevision }}
      </h3>
      <span class="ea-pill" :data-tone="qualityTone(comparison.match)">{{
        term(comparison.match)
      }}</span>
    </header>
    <div v-if="comparison.reasons.length" class="ea-muted">
      {{ comparison.reasons.map(term).join(' · ') }}
    </div>
    <div v-if="changedCorner" class="ea-note" data-tone="warn">
      {{
        t(
          'The worst corner changed. The two extrema may describe different paths.',
          '最差角发生切换，两次极值可能对应不同路径。',
        )
      }}
    </div>
    <div v-if="comparison.deltas.length" class="ea-toolbar">
      <label class="ea-row">
        {{ t('Metrics', '指标') }} {{ deltas.length }} / {{ comparison.deltas.length }}
        <input
          v-model="search"
          type="search"
          class="qt-input"
          :placeholder="t('Filter by label or ID', '按指标名称或 ID 筛选')"
        />
      </label>
      <span class="qt-note">{{
        t('Δ = current − baseline', 'Δ = 当前值 − 基线值')
      }}</span>
    </div>
    <div v-if="deltas.length" class="ea-scroll">
      <table :aria-label="t('Measured changes', '实测变化')">
        <thead>
          <tr>
            <th>{{ t('Metric', '指标') }}</th>
            <th>{{ t('Baseline', '基线') }}</th>
            <th>{{ t('Current', '当前') }}</th>
            <th>Δ</th>
            <th>{{ t('Trend', '趋势') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="d in deltas" :key="d.metric">
            <th scope="row" class="qt-wrap" :title="d.metric">
              {{ metric(d.metric) }} · {{ d.unit }}
            </th>
            <td>
              {{ formatValue(d.baseline) }}
              <span v-if="d.baselineCorner" class="qt-note">{{ d.baselineCorner }}</span>
            </td>
            <td>
              {{ formatValue(d.current) }}
              <span v-if="d.currentCorner" class="qt-note">{{ d.currentCorner }}</span>
            </td>
            <td>{{ signed(d.delta) }}</td>
            <td>
              <span
                class="ea-value"
                :data-tone="
                  d.trend === 'improved'
                    ? 'good'
                    : d.trend === 'regressed'
                      ? 'warn'
                      : 'neutral'
                "
              >
                {{ term(d.trend) }}
              </span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-else class="ea-muted">
      {{ t('No comparable measurements.', '没有可对照的实测值。') }}
    </div>
    <details v-if="comparison.parameterChangeCount">
      <summary>
        {{ t('Recorded parameter differences', '已记录的参数差异') }}
        · {{ comparison.parameterChanges.length }} / {{ comparison.parameterChangeCount }}
      </summary>
      <div v-if="comparison.parameterChangeCount > 1" class="ea-muted">
        {{
          t(
            'Several parameters changed together. Their individual effects are unknown.',
            '多个参数同时变化，无法归因到单项。',
          )
        }}
      </div>
      <div class="ea-scroll">
        <table :aria-label="t('Parameter differences', '参数差异')">
          <thead>
            <tr>
              <th>{{ t('Parameter', '参数') }}</th>
              <th>{{ t('Before', '基线') }}</th>
              <th>{{ t('After', '当前') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(p, index) in comparison.parameterChanges" :key="index">
              <th scope="row" class="qt-wrap">
                <code>{{ p.key }}</code>
              </th>
              <td class="qt-wrap">
                <code>{{ p.baseline == null ? '—' : value(p.baseline) }}</code>
              </td>
              <td class="qt-wrap">
                <code>{{ p.current == null ? '—' : value(p.current) }}</code>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </details>
  </section>
</template>
