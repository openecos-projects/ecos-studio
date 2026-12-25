<script setup lang="ts">
import { computed } from 'vue'
import { formatValue } from '../qualityLabels'
import { useDecisionLabels } from './decisionLabels'
import { useTuningLabels } from './tuningLabels'
import type { Decision, TuningProps } from './tuningModel'

const props = defineProps<
  Pick<TuningProps, 'locale' | 'report'> & { decision: Decision }
>()
const { t, value, metric, term } = useTuningLabels(props)
const { source, disposition, reason } = useDecisionLabels(props)
const units = computed(
  () => new Map(props.report.parameters.records.map((p) => [p.key, p.unit])),
)
const refs = computed(() => props.decision.references)
// ECC puts the primary explanation first. Rejections belong with their own source.
const notes = computed(() => {
  const explained = new Set(refs.value.map((r) => r.reason))
  return props.decision.reasons.slice(1).filter((code) => !explained.has(code))
})
const sources = computed(() => [...new Set(refs.value.map((r) => r.source))])
const conflicts = computed(
  () => refs.value.filter((r) => r.disposition === 'conflict').length,
)
const deferred = computed(
  () => refs.value.filter((r) => r.disposition === 'deferred').length,
)
const measurements = computed(() => {
  const { catalog, objectives, constraints, points } = props.report.comparison
  const metricUnits = new Map(catalog.map((m) => [m.metric, m.unit]))
  return new Map(
    points.map((p) => {
      const goals = objectives.map(
        (key) => metric(key) + ' ' + formatValue(p.metrics[key], metricUnits.get(key)),
      )
      const bounds = constraints.map((c, i) =>
        [
          metric(c.metric),
          c.operator,
          c.value,
          c.unit,
          '·',
          t('Measured', '实测'),
          formatValue(p.metrics[c.metric], c.unit),
          '·',
          t('Margin', '余量'),
          formatValue(p.margins[i], c.unit),
        ].join(' '),
      )
      return [p.workspaceId, [term(p.match), ...goals, ...bounds]]
    }),
  )
})
</script>

<template>
  <details
    v-if="decision.selection || refs.length || decision.omitted || notes.length"
    class="qt-references"
  >
    <summary>
      {{ t('References and past trials', '参考依据与历史对照') }}
    </summary>
    <slot />
    <div class="ea-row">
      <span v-if="sources.length" class="ea-muted">
        · {{ sources.map(source).join(' / ') }}</span
      >
      <span v-if="conflicts" class="ea-value" data-tone="warn">
        · {{ t('Conflicts', '冲突') }} {{ conflicts }}</span
      >
      <span v-if="deferred"> · {{ t('Deferred', '暂不采用') }} {{ deferred }}</span>
      <span v-if="decision.omitted" class="ea-muted">
        · {{ t('Omitted', '未展示') }} {{ decision.omitted }}</span
      >
    </div>
    <div v-if="notes.length" class="ea-muted">
      {{ t('Additional context', '补充说明') }} ·
      <span v-for="code in notes" :key="code" :title="code">{{ reason(code) }} </span>
    </div>
    <ul
      v-if="refs.length"
      class="qt-sources"
      :aria-label="t('Evidence and exclusions', '依据与取舍')"
    >
      <li
        v-for="(r, index) in refs"
        :key="index"
        :data-source="r.source"
        :data-disposition="r.disposition"
      >
        <div>
          <strong>{{ source(r.source) }}</strong>
          <span data-user-content v-if="r.workspaceId" class="qt-note">{{
            r.workspaceId
          }}</span>
          <span v-if="r.origin" class="qt-note"
            >{{ r.source === 'benchmark' ? t('Release', '版本') : t('Cause', '原因') }} ·
            {{ r.origin }}</span
          >
          <span v-if="r.samples !== null" class="qt-note"
            >{{ t('Samples', '样本') }} · {{ r.samples }}</span
          >
        </div>
        <div>
          <code>{{ r.key }}</code>
          <div>
            <strong>{{ value(r.value) }}</strong> {{ units.get(r.key) }}
          </div>
        </div>
        <div>
          <span
            class="ea-value"
            :data-tone="r.disposition === 'conflict' ? 'warn' : 'neutral'"
            >{{ disposition(r.disposition) }}</span
          >
          <div class="ea-muted" :title="r.reason">{{ reason(r.reason) }}</div>
          <template v-if="r.workspaceId">
            <span
              v-for="(text, i) in measurements.get(r.workspaceId)"
              :key="i"
              class="qt-note"
              >{{ text }}</span
            >
          </template>
        </div>
      </li>
    </ul>
  </details>
</template>

<style scoped>
.qt-references {
  border-top: 1px solid var(--border-subtle);
  padding-top: 8px;
}
.qt-sources {
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 26rem;
  overflow: auto;
}
.qt-sources li {
  display: grid;
  grid-template-columns: minmax(0, 0.68fr) minmax(0, 1fr) minmax(0, 1.2fr);
  align-items: start;
  gap: 8px 14px;
  border-top: 1px solid var(--border-subtle);
  padding: 10px 4px;
  overflow-wrap: anywhere;
}
@container analysis (max-width: 570px) {
  .qt-sources li {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
