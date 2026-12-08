<template>
  <div class="timing-kpis" :class="{ 'is-compact': compact }">
    <div class="timing-kpi" :class="slackTone(overview.worstSetup?.wns)">
      <span>{{ t('timingKpisWorstSetupWNS') }}</span>
      <strong>{{ formatSlack(overview.worstSetup?.wns) }}</strong>
      <small v-if="attributesCorner" :title="overview.worstSetup?.corner">{{
        overview.worstSetup?.corner ?? '--'
      }}</small>
    </div>
    <div class="timing-kpi" :class="slackTone(worstSetupTns?.tns)">
      <span>{{ t('timingKpisWorstSetupTNS') }}</span>
      <strong>{{ formatSlack(worstSetupTns?.tns) }}</strong>
      <small v-if="attributesCorner" :title="worstSetupTns?.corner">{{
        worstSetupTns?.corner ?? '--'
      }}</small>
    </div>
    <div class="timing-kpi" :class="slackTone(overview.worstHold?.wns)">
      <span>{{ t('timingKpisWorstHoldWNS') }}</span>
      <strong>{{ formatSlack(overview.worstHold?.wns) }}</strong>
      <small v-if="attributesCorner" :title="overview.worstHold?.corner">{{
        overview.worstHold?.corner ?? '--'
      }}</small>
    </div>
    <div class="timing-kpi" :class="slackTone(worstHoldTns?.tns)">
      <span>{{ t('timingKpisWorstHoldTNS') }}</span>
      <strong>{{ formatSlack(worstHoldTns?.tns) }}</strong>
      <small v-if="attributesCorner" :title="worstHoldTns?.corner">{{
        worstHoldTns?.corner ?? '--'
      }}</small>
    </div>
    <div class="timing-kpi" :class="thirdTone">
      <span>{{ thirdLabel }}</span>
      <strong>{{ thirdValue }}</strong>
      <small>{{ thirdHint }}</small>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from '@/i18n'
import { computed } from 'vue'
import type { StaOverviewModel } from '../flow-insights/flowInsightsData'
import { formatFrequency, formatSlack, slackTone } from './timingFormat'

const { t } = useI18n()

const props = defineProps<{
  overview: StaOverviewModel
  compact?: boolean
}>()

const hasFrequency = computed(() => props.overview.frequencyMhz !== null)
/** Corner attribution is redundant when the summary covers a single corner. */
const attributesCorner = computed(() => props.overview.corners.length > 1)
const worstSetupTns = computed(() => worstTns('setup'))
const worstHoldTns = computed(() => worstTns('hold'))

function worstTns(
  analysisType: 'setup' | 'hold',
): { corner: string; tns: number } | null {
  const values = props.overview.corners.flatMap((row) => {
    const tns = row[analysisType]?.tns
    return row.missing || tns === null || tns === undefined
      ? []
      : [{ corner: row.corner, tns }]
  })
  return values.sort((left, right) => left.tns - right.tns)[0] ?? null
}

const thirdLabel = computed(() =>
  hasFrequency.value ? t('timingKpisFrequency') : t('timingKpisViolatingPaths'),
)

const thirdValue = computed(() =>
  hasFrequency.value
    ? formatFrequency(props.overview.frequencyMhz)
    : props.overview.setupViolationCount === null ||
        props.overview.holdViolationCount === null
      ? '—'
      : String(props.overview.setupViolationCount + props.overview.holdViolationCount),
)

const thirdHint = computed(() => {
  if (hasFrequency.value) {
    const met = props.overview.allCornersMet
    if (met === null || met === undefined) return ''
    return met ? t('timingKpisAllCornersMet') : t('timingKpisViolations')
  }
  return t('timingKpisSetupHoldNVP')
})

const thirdTone = computed(() => {
  if (hasFrequency.value) {
    const met = props.overview.allCornersMet
    if (met === null || met === undefined) return ''
    return met ? 'is-good' : 'is-bad'
  }
  if (
    props.overview.setupViolationCount === null ||
    props.overview.holdViolationCount === null
  ) {
    return ''
  }
  const violations =
    props.overview.setupViolationCount + props.overview.holdViolationCount
  return violations > 0 ? 'is-bad' : 'is-good'
})
</script>

<style scoped>
.timing-kpis {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.timing-kpi {
  background: color-mix(in srgb, var(--bg-primary) 74%, transparent);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 14px;
}

.timing-kpi span {
  color: var(--text-secondary);
  font-size: 10px;
}

.timing-kpi strong {
  color: var(--text-primary);
  font-size: 16px;
  font-variant-numeric: tabular-nums;
}

.timing-kpi small {
  color: var(--text-secondary);
  font-size: 9px;
}

.timing-kpi.is-good strong {
  color: var(--success-color);
}

.timing-kpi.is-bad strong {
  color: var(--danger-color);
}

.timing-kpis.is-compact {
  gap: 4px;
}

.timing-kpis.is-compact .timing-kpi {
  border-radius: 6px;
  flex: 1 1 90px;
  gap: 1px;
  min-width: 0;
  padding: 4px 8px;
}

.timing-kpis.is-compact .timing-kpi span {
  font-size: 9px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.timing-kpis.is-compact .timing-kpi strong {
  font-size: 12px;
}

.timing-kpis.is-compact .timing-kpi small {
  font-size: 9px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
