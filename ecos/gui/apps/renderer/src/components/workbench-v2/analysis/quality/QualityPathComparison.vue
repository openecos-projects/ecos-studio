<script setup lang="ts">
import { computed } from 'vue'
import type { QualityAnalysisReport } from '@ecos-studio/shared'
import { qualityLabel, qualityTone, slackPs, type QualityLocale } from './qualityLabels'

type Timing = QualityAnalysisReport['timing']
const props = defineProps<{
  summary: NonNullable<Timing['comparison']>
  path?: Timing['paths'][number]
  comparison: QualityAnalysisReport['comparison']
  locale: QualityLocale
}>()
const label = (en: string, zh: string) => (props.locale === 'zh' ? zh : en)
const match = computed(() =>
  props.summary.paths.find(
    (row) =>
      row.currentId === props.path?.id &&
      row.corner === props.path.corner &&
      row.analysisType === props.path.analysisType,
  ),
)
const values = computed(() => {
  const row = match.value
  if (!row) return []
  return [
    [label('Baseline slack', '基线余量'), row.baselineSlackNs],
    [label('Current slack', '当前余量'), row.currentSlackNs],
    ['Δ Slack', row.deltaNs],
    [label('Δ Arrival', '到达时间变化'), row.arrivalDeltaNs],
    [label('Δ Required', '要求时间变化'), row.requiredDeltaNs],
    [label('Δ Cell delay', '单元延时变化'), row.cellDeltaNs],
    [label('Δ Net delay', '网络延时变化'), row.netDeltaNs],
    [label('Δ Clock delay difference', '时钟延时差变化'), row.clockDeltaNs],
    ['Δ CPPR', row.cpprDeltaNs],
  ] as const
})
</script>

<template>
  <div class="ea-stack qa-divider">
    <div class="ea-toolbar">
      <h4>{{ label('Path comparison', '路径对照') }} · {{ comparison.baselineId }}</h4>
      <span class="ea-pill" :data-tone="qualityTone(comparison.match)">
        {{ qualityLabel(locale, comparison.match) }}
      </span>
    </div>
    <p v-if="summary.status === 'unavailable'" class="qa-note">
      {{
        label(
          'Path samples cannot be compared for this baseline.',
          '无法对照该基线的路径样本。',
        )
      }}
    </p>
    <template v-else>
      <p class="ea-muted">
        {{ label('Matches', '已匹配') }} {{ summary.matched }} /
        {{ summary.currentSamples }} · {{ label('Ambiguous', '多义') }}
        {{ summary.ambiguous }} · {{ label('Unmatched', '未匹配') }}
        {{ summary.unmatched }} · {{ label('Baseline samples', '基线样本') }}
        {{ summary.baselineSamples }}
      </p>
      <p class="qa-note">
        {{
          label(
            'Only preview samples are compared. A missing match does not prove that a path disappeared.',
            '对照仅覆盖预览样本，未匹配不能说明路径已消失。',
          )
        }}
        <span v-if="summary.truncated || summary.status === 'partial'">
          {{ label('Partial coverage.', '覆盖不完整。') }}
        </span>
        <span v-if="comparison.match === 'observational'">
          {{ label('Use these observations as leads only.', '观测差异仅供排查。') }}
        </span>
      </p>
      <template v-if="match">
        <strong>
          {{
            match.relation === 'same_arcs'
              ? label('Same arc sequence', '相同延时弧序列')
              : label('Same endpoints', '相同端点')
          }}
          · {{ label('Current minus baseline', '当前减基线') }}
        </strong>
        <dl class="qa-summary">
          <div v-for="[name, amount] of values" :key="name">
            <dt>{{ name }}</dt>
            <dd :title="amount == null ? undefined : amount + ' ns'">
              {{ slackPs(amount) }}
            </dd>
          </div>
        </dl>
        <span class="qa-source">{{ match.baselineId }} → {{ match.currentId }}</span>
      </template>
      <p v-else-if="path" class="ea-muted">
        {{ label('No unique result for the selected path.', '当前路径未返回唯一对照。') }}
      </p>
    </template>
  </div>
</template>
