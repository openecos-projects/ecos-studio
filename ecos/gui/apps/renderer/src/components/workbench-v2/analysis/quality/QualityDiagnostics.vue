<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { computed, ref } from 'vue'
import type { QualityAnalysisReport } from '@ecos-studio/shared'
import { analysisLabel } from '../analysisI18n'

import RecordedParameter from './RecordedParameter.vue'
import {
  formatValue,
  qualityLabel,
  qualityTone,
  type QualityLocale,
} from './qualityLabels'

type Finding = QualityAnalysisReport['findings'][number]
type Destination = 'timing' | 'physical' | 'power' | 'stages' | 'resources' | 'parameters'

type Target = [Destination, string?] | 'scope' | 'coverage' | 'overview'
function destination(entry: Finding): Target | undefined {
  switch (entry.action) {
    case 'review_hold_paths':
      return ['timing', 'hold']
    case 'review_setup_paths':
      return ['timing', 'setup']
    case 'inspect_io_constraints':
    case 'inspect_drv':
      return ['timing']
    case 'review_power_model':
      return ['power']
    case 'inspect_geometry':
      return entry.code === 'flow_failure' ? ['stages'] : ['physical', 'drc']
    case 'trace_connectivity':
      return ['physical', 'lvs']
    case 'review_antenna':
    case 'check_equivalence':
      return ['physical']
    case 'inspect_resource_limits':
      return ['resources']
    case 'verify_parameters':
      return ['parameters']
    case 'inspect_tool_failure':
    case 'verify_scope':
      return 'scope'
    case 'verify_coverage':
    case 'verify_artifacts':
      return 'coverage'
    case 'review_gate':
      return 'overview'
    default: {
      const clue = [entry.step, entry.metric, entry.gate].join(' ').toLowerCase()
      if (/drc|lvs/.test(clue)) return ['physical', clue.includes('lvs') ? 'lvs' : 'drc']
      if (/timing|sta_|\bsta\b|setup|hold/.test(clue)) return ['timing']
      if (/power|emir/.test(clue)) return ['power']
      if (/routing|place|floorplan/.test(clue)) return ['physical']
      return ['stages']
    }
  }
}
const props = defineProps<{ report: QualityAnalysisReport; locale: QualityLocale }>()
const emit = defineEmits<{
  select: [page: Destination, key?: string]
  overview: []
}>()
const label = (en: string, zh: string) => (props.locale === 'zh' ? zh : en)
const t = (code: string) => qualityLabel(props.locale, code)
const metric = (id: string) => {
  const local = t(id)
  return local !== id ? local : analysisLabel(props.locale === 'zh' ? 'zh-CN' : 'en', id)
}
const reading = (amount: number | null, unit: string) =>
  formatValue(amount, unit === 'count' ? '' : unit)
const execution = ref<HTMLDetailsElement>()
const coverage = ref<HTMLDetailsElement>()
function follow(entry: Finding) {
  const target = destination(entry)
  if (!target) return
  if (Array.isArray(target)) return emit('select', ...target)
  if (target === 'overview') return emit('overview')
  const details = target === 'scope' ? execution.value : coverage.value
  if (details) {
    details.open = true
    details.querySelector('summary')?.focus({ preventScroll: true })
    details.scrollIntoView?.({ block: 'start' })
  }
}
const scope = computed(() => props.report.scope)
const spanRows = computed(
  () =>
    [
      [label('Requested', '已请求'), scope.value.requestedSteps],
      [label('Completed', '已完成'), scope.value.completedSteps],
      [label('Skipped', '跳过'), scope.value.skippedSteps],
      [label('Blocked', '阻断'), scope.value.blockedSteps],
    ] as const,
)
const parameters = computed(
  () => new Map(props.report.parameters.records.map((record) => [record.key, record])),
)
</script>
<template>
  <div class="qa-section">
    <div class="ea-queue ea-stack">
      <article
        v-for="entry of report.findings"
        :key="entry.id"
        class="ea-note qa-finding"
        :data-tone="qualityTone(entry.severity)"
      >
        <div class="ea-stack">
          <div class="ea-row">
            <strong class="ea-value ea-dot">{{ t(entry.severity) }}</strong>
            <strong>{{ t(entry.code) }}</strong>
            <span v-if="entry.step" class="ea-muted">{{ stepTitleFor(entry.step) }}</span>
          </div>
          <div v-if="entry.metric" class="ea-row">
            <span :title="entry.metric">{{ metric(entry.metric) }}</span>
            <b :title="entry.value?.toString()">{{ reading(entry.value, entry.unit) }}</b>
            <span class="ea-muted" v-if="entry.threshold != null">
              {{ label('Recorded limit', '原记录要求') }} {{ entry.operator }}
              {{ reading(entry.threshold, entry.unit) }}
            </span>
          </div>
          <div v-if="entry.affectedSteps.length" class="ea-muted">
            {{ label('Affected steps', '受影响步骤') }} ·
            {{ entry.affectedSteps.map(stepTitleFor).join(' → ') }}
          </div>
          <div class="qa-origin ea-row">
            <span v-if="entry.gate"
              >{{ label('Gate', '门禁') }}
              <code class="qa-source">{{ entry.gate }}</code></span
            >
            <span
              >{{ label('Source', '来源') }}
              <code class="qa-source" :title="entry.id">{{
                entry.source || '—'
              }}</code></span
            >
          </div>
        </div>
        <div class="ea-stack">
          <div v-if="destination(entry)">
            <button
              type="button"
              class="ea-link"
              :data-action="entry.action"
              @click="follow(entry)"
            >
              {{ t(entry.action) }} →
            </button>
          </div>
          <span v-else>{{ t(entry.action) }}</span>
          <div class="qa-tags" v-if="entry.relatedKeys.length">
            <RecordedParameter
              v-for="key of entry.relatedKeys.slice(0, 2)"
              :key="key"
              :name="key"
              :record="parameters.get(key)"
              :locale="locale"
              @inspect="emit('select', 'parameters', $event)"
            />
          </div>
          <details v-if="entry.relatedKeys.length > 2">
            <summary>
              {{ label('More parameters', '更多参数') }} ·
              {{ entry.relatedKeys.length - 2 }}
            </summary>
            <div class="qa-tags">
              <RecordedParameter
                v-for="key of entry.relatedKeys.slice(2)"
                :key="key"
                :name="key"
                :record="parameters.get(key)"
                :locale="locale"
                @inspect="emit('select', 'parameters', $event)"
              />
            </div>
          </details>
        </div>
      </article>
    </div>
    <details ref="execution" class="ea-card">
      <summary>
        {{ label('Execution scope', '执行范围') }} · {{ scope.completedSteps.length }} /
        {{ scope.requestedSteps.length }} ·
        {{
          scope.fullFlow
            ? label('Full flow', '全流程')
            : label('Scoped or unconfirmed', '限定范围或尚未确认')
        }}
      </summary>
      <dl class="qa-steps">
        <dt>{{ label('Recorded run status', '执行记录') }}</dt>
        <dd>{{ t(report.states.execution) }}</dd>
        <dt>{{ label('Step range', '起止步骤') }}</dt>
        <dd>
          {{ stepTitleFor(scope.startStep ?? '—') }} →
          {{ stepTitleFor(scope.endStep ?? '—') }}
        </dd>
        <template v-for="[name, steps] of spanRows" :key="name">
          <dt>{{ name }}</dt>
          <dd>{{ steps.map(stepTitleFor).join(' → ') || '—' }}</dd>
        </template>
        <template v-if="scope.failedStep || scope.failureKind">
          <dt>{{ label('First failure', '首次失败') }}</dt>
          <dd>
            {{
              [scope.failedStep && stepTitleFor(scope.failedStep), scope.failureKind]
                .filter(Boolean)
                .join(' · ')
            }}
          </dd>
        </template>
        <dt>{{ label('Source', '来源') }}</dt>
        <dd class="qa-source">{{ scope.source }}</dd>
      </dl>
    </details>
    <details ref="coverage" class="ea-card">
      <summary>
        {{ label('Evidence gaps and provenance', '证据缺口与来源') }} ·
        {{ report.issues.length }}
      </summary>
      <div class="ea-stack">
        <div class="qa-sources ea-stack" v-if="report.issues.length">
          <div class="ea-row" v-for="(issue, index) of report.issues" :key="index">
            <b>{{ t(issue.code) }}</b>
            <span>{{ issue.step && stepTitleFor(issue.step) }}</span>
            <span class="qa-source">{{ issue.source }}</span>
          </div>
        </div>
        <dl class="qa-steps">
          <dt>{{ label('Evidence coverage', '证据覆盖') }}</dt>
          <dd>{{ t(report.states.evidence) }}</dd>
          <dt>{{ label('Analysis version', '分析版本') }}</dt>
          <dd class="qa-source">{{ report.analysisVersion }}</dd>
        </dl>
      </div>
    </details>
  </div>
</template>
