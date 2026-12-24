<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { EngineeringVerificationSummary } from '@ecos-studio/shared'
import { exportCsv } from '../workbenchExport'
import { useAnalysisI18n } from './analysisI18n'
import type { AnalysisTone, AnalysisKpi } from './analysisTypes'
import { num } from './analysisFormat'
import AnalysisCopyText from './AnalysisCopyText.vue'
import AnalysisKpiStrip from './AnalysisKpiStrip.vue'
const props = defineProps<{
  gate: 'drc' | 'antenna'
  verification: EngineeringVerificationSummary
  tone: AnalysisTone
}>()
const { t } = useAnalysisI18n()
const a = computed(() => props.verification.antenna)
const drc = computed(() => props.verification.drc)
const antenna = computed(() => props.gate === 'antenna')
const count = computed(() =>
  antenna.value ? a.value.violationCount : drc.value.totalViolations,
)
const coverage = computed<AnalysisKpi[]>(() => [
  { label: t('signalNets'), value: num(a.value.signalNetCount) },
  { label: t('gatePins'), value: num(a.value.pinsWithGateArea) },
  {
    label: t('missingPins'),
    value: num(a.value.pinsMissingAntennaInfo),
    tone: (a.value.pinsMissingAntennaInfo ?? 0) > 0 ? 'warn' : 'neutral',
  },
  {
    label: t('skipped'),
    value: num(a.value.skippedSegments),
    tone: (a.value.skippedSegments ?? 0) > 0 ? 'warn' : 'neutral',
  },
])
const rule = ref('')
const layer = ref('')
function filter(r = '', l = '') {
  rule.value = r
  layer.value = l
}
watch(
  () => props.verification,
  () => filter(),
)
const matrix = computed(() => {
  if (!antenna.value) return drc.value
  const matrix: Record<string, Record<string, number>> = Object.create(null)
  const layers = new Set<string>()
  for (const row of a.value.violations) {
    layers.add(row.layer)
    const counts = (matrix[row.rule] ??= Object.create(null))
    counts[row.layer] = (counts[row.layer] ?? 0) + 1
  }
  return {
    rules: [...new Set([...Object.keys(a.value.distribution), ...Object.keys(matrix)])],
    layers: [...layers],
    matrix,
  }
})
const maximum = computed(() =>
  Object.values(matrix.value.matrix).reduce(
    (max, row) => Object.values(row).reduce((m, n) => Math.max(m, n), max),
    1,
  ),
)
function heat(r: string, l: string) {
  const value = matrix.value.matrix[r]?.[l] ?? 0
  return value
    ? 'color-mix(in srgb, var(--error-color) ' +
        (8 + (24 * value) / maximum.value) +
        '%, var(--bg-secondary))'
    : ''
}
const rows = computed(() => {
  const list = antenna.value
    ? a.value.violations.map((v) => ({ ...v, nets: [v.net] }))
    : drc.value.violations.map((v) => ({ ...v, ratio: null, limit: null }))
  return list.filter(
    (v) =>
      (!rule.value || v.rule === rule.value) && (!layer.value || v.layer === layer.value),
  )
})
const preview = computed(() => rows.value.slice(0, 200))
const unavailable = computed(() => {
  if (antenna.value || rows.value.length) return false
  if (!rule.value && !layer.value && (count.value ?? 0) > 0) return true
  return matrix.value.rules.some(
    (r) =>
      (!rule.value || r === rule.value) &&
      matrix.value.layers.some(
        (l) =>
          (!layer.value || l === layer.value) && (matrix.value.matrix[r]?.[l] ?? 0) > 0,
      ),
  )
})
function csv() {
  const extra = antenna.value ? [t('ratio'), t('limit')] : []
  exportCsv(props.gate + '.csv', [
    [t('rule'), t('layer'), t('net'), t('coords'), ...extra],
    ...rows.value.map((v) => [
      v.rule,
      v.layer,
      v.nets.join(', '),
      v.bboxUm?.join(', '),
      ...(antenna.value ? [v.ratio, v.limit] : []),
    ]),
  ])
}
</script>
<template>
  <AnalysisKpiStrip v-if="antenna" :items="coverage" />
  <div v-if="count === 0" class="ea-note ea-value" :data-tone="tone">
    {{ t(gate) }} ·
    {{
      tone === 'good'
        ? t('clean')
        : t(tone === 'bad' ? 'fail' : tone === 'warn' ? 'warn' : 'unknown') +
          ' · ' +
          t('violations') +
          ' 0'
    }}
  </div>
  <section class="ea-card" v-else>
    <header class="ea-toolbar">
      <h3>{{ t('matrix') }} · {{ count == null ? t('unknown') : num(count) }}</h3>
      <button class="ea-btn" type="button" v-if="rule || layer" @click="filter()">
        {{ t('reset') }} · {{ rule }} {{ layer }}
      </button>
    </header>
    <span
      v-if="verification[gate].violationsTruncated"
      class="ea-note"
      data-tone="warn"
      >{{ t('truncated') }}</span
    >
    <div class="ea-scroll" v-if="matrix.rules.length">
      <table>
        <thead>
          <tr>
            <th>{{ t('rule') }}</th>
            <th v-for="l in matrix.layers" :key="l">
              <button
                class="ea-link"
                type="button"
                :aria-pressed="layer === l"
                @click="filter('', l)"
              >
                {{ l }}
              </button>
            </th>
            <th v-if="antenna">{{ t('total') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in matrix.rules" :key="r">
            <th>
              <button
                class="ea-link"
                type="button"
                :aria-pressed="rule === r"
                @click="filter(r)"
              >
                {{ r }}
              </button>
            </th>
            <td v-for="l in matrix.layers" :key="l" :style="{ background: heat(r, l) }">
              <button
                type="button"
                class="ea-link"
                :aria-pressed="rule === r && layer === l"
                :aria-label="r + ' · ' + l"
                @click="filter(r, l)"
              >
                {{
                  num(
                    matrix.matrix[r]?.[l] ??
                      (antenna && a.violationsTruncated ? null : 0),
                  )
                }}
              </button>
            </td>
            <td v-if="antenna">{{ num(a.distribution[r]) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-if="unavailable" class="ea-note ea-value" data-tone="warn">
      {{ t('unavailablePreview', num(count)) }}
    </p>
    <template v-else>
      <header class="ea-toolbar">
        <h3>{{ t('summary') }} · {{ rows.length }}</h3>
        <span v-if="rows.length > preview.length">{{
          t('showing', preview.length)
        }}</span>
        <button type="button" class="ea-btn" :disabled="!rows.length" @click="csv">
          {{ t('csv') }}
        </button>
      </header>
      <div v-if="rows.length" class="ea-scroll">
        <table>
          <thead>
            <tr>
              <th>{{ t('rule') }}</th>
              <th>{{ t('layer') }}</th>
              <th>{{ t('net') }}</th>
              <th>{{ t('coords') }}</th>
              <th v-if="antenna">{{ t('ratioLimit') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(v, i) in preview" :key="i">
              <td>{{ v.rule }}</td>
              <td>{{ v.layer }}</td>
              <td><AnalysisCopyText v-for="net in v.nets" :key="net" :text="net" /></td>
              <td><AnalysisCopyText :text="v.bboxUm?.join(', ') ?? ''" /></td>
              <td v-if="antenna">{{ num(v.ratio) }} / {{ num(v.limit) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <span v-else class="ea-muted">{{ t('none') }}</span>
    </template>
  </section>
</template>
