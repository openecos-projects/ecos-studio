<script setup lang="ts">
import { computed, ref } from 'vue'
import { duration } from '../../analysisFormat'
import { formatValue, qualityTone } from '../qualityLabels'
import type { Experiment, TuningProps } from './tuningModel'
import { displayMetrics, useTuningLabels } from './tuningLabels'

const props = defineProps<
  Pick<TuningProps, 'report' | 'locale'> & { disabled: boolean }
>()
const emit = defineEmits<{ draft: [experiment: Experiment] }>()
const { t, term, metric, value } = useTuningLabels(props)
const comparison = computed(() => props.report.comparison)
const workspaces = computed(
  () => new Map(props.report.history.workspaces.map((w) => [w.workspaceId, w])),
)
const points = computed(
  () => new Map(comparison.value.points.map((p) => [p.workspaceId, p])),
)
const units = computed(
  () => new Map(comparison.value.catalog.map((m) => [m.metric, m.unit])),
)
const editable = computed(
  () =>
    new Set(
      props.report.parameters.records.filter((r) => !r.outputOnly).map((r) => r.key),
    ),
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

function readings(id: string, keys: string[]) {
  const metrics = points.value.get(id)?.metrics
  return (
    displayMetrics(
      comparison.value,
      keys.map((metric) => ({ metric })),
    )
      .map(
        ({ metric: key }) =>
          metric(key) + ' ' + formatValue(metrics?.[key], units.value.get(key)),
      )
      .join(' · ') || '—'
  )
}

function signed(n: number | null) {
  return (n != null && n > 0 ? '+' : '') + formatValue(n)
}
</script>

<template>
  <section v-if="comparison.baselineId" class="ea-card">
    <header class="ea-toolbar">
      <h3>
        {{ t('Measured changes', '实测变化') }} · {{ comparison.baselineId }} →
        {{ report.workspaceId }}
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
  <section v-if="comparison.experiments.length" class="ea-card">
    <h3>{{ t('One-parameter trials to verify', '待验证的单参数试验') }}</h3>
    <article
      v-for="e in comparison.experiments"
      :key="e.workspaceId + '/' + e.key"
      class="qt-panel ea-stack"
    >
      <header class="ea-toolbar">
        <strong
          ><code>{{ e.key }}</code> · {{ value(e.from) }} → {{ value(e.to) }}</strong
        >
        <span class="ea-pill" :data-tone="e.type === 'replay' ? 'warn' : 'neutral'">
          {{
            e.type === 'replay'
              ? t('Observation only · unverified', '仅历史观察 · 条件未核验')
              : t('Independent check needed', '需独立复验')
          }}
        </span>
      </header>
      <div class="ea-row">
        <span
          >{{ t('Current to observed', '当前 → 历史观察') }} · {{ report.workspaceId }} →
          {{ e.workspaceId }}</span
        >
        <span
          >{{ t('Recorded cost', '实测代价') }} ·
          {{ duration(workspaces.get(e.workspaceId)?.elapsedSeconds) }} ·
          {{ formatValue(workspaces.get(e.workspaceId)?.peakRssMiB, 'MiB') }}</span
        >
        <span
          >{{ t('Samples', '样本') }} {{ e.repeats }} · {{ t('Conflicts', '冲突') }}
          {{ e.conflicts }}</span
        >
      </div>
      <div>{{ t('Improved', '改善') }} · {{ readings(e.workspaceId, e.improved) }}</div>
      <div>{{ t('Regressed', '回退') }} · {{ readings(e.workspaceId, e.regressed) }}</div>
      <div class="ea-toolbar">
        <span class="ea-muted qt-grow">{{ e.checks.map(term).join(' · ') }}</span>
        <button
          v-if="editable.has(e.key) && e.to !== '[redacted]'"
          class="ea-btn"
          type="button"
          :disabled="disabled"
          @click="emit('draft', e)"
        >
          {{ t('Add to preview draft', '添加到预览草稿') }}
        </button>
      </div>
    </article>
  </section>
</template>
