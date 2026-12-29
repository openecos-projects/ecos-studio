<script setup lang="ts">
import { computed } from 'vue'
import { duration } from '../../analysisFormat'
import { formatValue } from '../qualityLabels'
import type { Experiment, TuningProps } from './tuningModel'
import { useTuningLabels, displayMetrics } from './tuningLabels'

const props = defineProps<
  Pick<TuningProps, 'report' | 'locale'> & { trial: Experiment }
>()
const { t, term, metric } = useTuningLabels(props)
const workspace = computed(() =>
  props.report.history.workspaces.find((w) => w.workspaceId === props.trial.workspaceId),
)
const rows = computed(() => {
  const { comparison, workspaceId } = props.report
  const current = comparison.points.find((p) => p.workspaceId === workspaceId)
  const observed = comparison.points.find(
    (p) => p.workspaceId === props.trial.workspaceId,
  )
  const units = new Map(comparison.catalog.map((m) => [m.metric, m.unit]))
  const goals = new Set([
    ...comparison.objectives,
    ...comparison.constraints.map((c) => c.metric),
  ])
  const trends = new Map<string, string>()
  for (const id of props.trial.improved) trends.set(id, 'improved')
  for (const id of props.trial.regressed) trends.set(id, 'regressed')
  const keys = new Set([...goals, ...trends.keys()])
  return displayMetrics(
    comparison,
    [...keys].map((key) => ({
      metric: key,
      trend: trends.get(key),
      goal: goals.has(key),
      current: formatValue(current?.metrics[key], units.get(key)),
      measured: formatValue(observed?.metrics[key], units.get(key)),
    })),
  )
})
const requested = computed(() => rows.value.filter((row) => row.goal))
const other = computed(() => rows.value.filter((row) => !row.goal))
</script>

<template>
  <div class="ea-stack qt-trial">
    <div class="ea-row">
      <strong
        >{{ t('Measured in', '实测工作区') }} · {{ trial.workspaceId }}
        <template v-if="workspace"> · r{{ workspace.workspaceRevision }}</template>
      </strong>
      <span
        >{{ t('Samples', '样本') }} {{ trial.repeats }} · {{ t('Conflicts', '冲突') }}
        {{ trial.conflicts }}</span
      >
      <span
        v-if="
          workspace && (workspace.elapsedSeconds != null || workspace.peakRssMiB != null)
        "
        class="ea-muted"
        >{{ t('Recorded cost', '实测代价') }} · {{ duration(workspace.elapsedSeconds) }} ·
        {{ formatValue(workspace.peakRssMiB, 'MiB') }}</span
      >
    </div>
    <div v-if="requested.length" class="qt-readings">
      <div v-for="r in requested" :key="r.metric" class="qt-reading">
        <div class="ea-row">
          <strong :title="r.metric">{{ metric(r.metric) }}</strong>
          <span
            v-if="r.trend"
            class="ea-value"
            :data-tone="r.trend === 'improved' ? 'good' : 'warn'"
            >{{ term(r.trend) }}</span
          >
        </div>
        <div>
          {{ t('Current', '当前') }} {{ r.current }} → {{ t('Observed', '历史实测') }}
          {{ r.measured }}
        </div>
      </div>
    </div>
    <details v-if="other.length || trial.checks.length">
      <summary>
        <template v-if="other.length"
          >{{ t('Other measured changes', '其他实测变化') }} ·
          {{ other.length }}</template
        >
        <template v-if="trial.checks.length"
          >{{ other.length ? ' · ' : '' }}{{ t('Checks', '复核项') }} ·
          {{ trial.checks.length }}</template
        >
      </summary>
      <div v-if="trial.checks.length" class="ea-muted">
        {{ trial.checks.map(term).join(' · ') }}
      </div>
      <div v-if="other.length" class="ea-scroll">
        <table :aria-label="t('Other measured changes', '其他实测变化')">
          <thead>
            <tr>
              <th>{{ t('Metric', '指标') }}</th>
              <th>{{ t('Current', '当前') }}</th>
              <th data-user-content>{{ trial.workspaceId }}</th>
              <th>{{ t('Trend', '趋势') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in other" :key="r.metric">
              <th scope="row" class="qt-wrap" :title="r.metric">
                {{ metric(r.metric) }}
              </th>
              <td>{{ r.current }}</td>
              <td>{{ r.measured }}</td>
              <td>
                <span
                  v-if="r.trend"
                  class="ea-value"
                  :data-tone="r.trend === 'improved' ? 'good' : 'warn'"
                  >{{ term(r.trend) }}</span
                >
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </details>
  </div>
</template>

<style scoped>
.qt-trial {
  overflow-wrap: anywhere;
}
.qt-readings {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(265px, 100%), 1fr));
  gap: 10px;
}
.qt-reading {
  display: grid;
  gap: 4px;
  padding: 8px 12px;
  border-inline-start: 2px solid var(--accent-color);
  background: var(--bg-tertiary);
  font-variant-numeric: tabular-nums;
}
</style>
