<script setup lang="ts">
import { computed, ref } from 'vue'
import type { QualityAnalysisReport } from '@ecos-studio/shared'
import { analysisLabel } from '../analysisI18n'
import { duration } from '../analysisFormat'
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
    default:
      return undefined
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
type Reading = 'currentSeconds' | 'currentPeakRssMiB'
function highestReading(key: Reading) {
  let peak: { step: string; amount: number } | undefined
  for (const row of props.report.history.steps) {
    const amount = row[key]
    if (amount != null && (!peak || amount > peak.amount))
      peak = { step: row.step, amount }
  }
  return peak
}
const longest = computed(() => highestReading('currentSeconds'))
const largest = computed(() => highestReading('currentPeakRssMiB'))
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
const severity = ref<'all' | Finding['severity']>('all')
const filters = ['all', 'blocker', 'warning', 'review'] as const
const rows = computed(() =>
  props.report.findings.filter(
    (entry) => severity.value === 'all' || entry.severity === severity.value,
  ),
)
const destinations = computed(
  () =>
    [
      {
        page: 'timing',
        label: 'Setup WS',
        check: 'setup',
        value: formatValue(props.report.timing.setup.wnsNs, 'ns'),
      },
      {
        page: 'timing',
        label: 'Hold WS',
        check: 'hold',
        value: formatValue(props.report.timing.hold.wnsNs, 'ns'),
      },
      {
        page: 'physical',
        label: 'DRC',
        check: 'drc',
        value: formatValue(props.report.evidence.physical.drc.total),
      },
      {
        page: 'physical',
        label: 'LVS',
        check: 'lvs',
        value: formatValue(props.report.evidence.physical.lvs.total),
      },
      {
        page: 'power',
        check: undefined,
        label: label('Power', '总功耗'),
        value: formatValue(props.report.evidence.power.totalUw, 'µW'),
      },
    ] as const,
)
const parameters = computed(
  () => new Map(props.report.parameters.records.map((record) => [record.key, record])),
)
const changed = computed(() =>
  props.report.parameters.records.filter(
    (row) =>
      row.status === 'drift' || row.status === 'conflict' || row.status === 'overridden',
  ),
)
</script>

<template>
  <div class="qa-section">
    <div class="qa-links">
      <button
        v-for="item in destinations"
        :key="item.label"
        class="ea-btn qa-metric"
        type="button"
        :data-metric="item.check"
        @click="emit('select', item.page, item.check)"
      >
        <span class="qa-kicker">{{ item.label }} ↗</span>
        <strong>{{ item.value }}</strong>
      </button>
    </div>
    <section class="ea-card">
      <div class="ea-toolbar">
        <h3>
          {{ label('Recorded constraints and observations', '调优约束与观察记录') }}
        </h3>
        <div class="ea-row">
          <button
            v-for="kind of filters"
            :key="kind"
            class="ea-link"
            type="button"
            :aria-pressed="severity === kind"
            @click="severity = kind"
          >
            {{ kind === 'all' ? label('All', '全部') : t(kind) }}
            ·
            {{
              kind === 'all'
                ? report.findings.length
                : report.findings.filter((f) => f.severity === kind).length
            }}
          </button>
        </div>
      </div>
      <p class="ea-muted">
        {{
          label(
            'Check the original gate or step record first. Parameter links show recorded values and do not imply a recommendation.',
            '调整参数前，请核对原门禁或步骤记录。关联参数用于追溯取值来源，不代表调参建议。',
          )
        }}
      </p>
      <div class="ea-queue ea-stack" v-if="rows.length">
        <article
          v-for="entry of rows"
          :key="entry.id"
          class="ea-note qa-finding"
          :data-tone="qualityTone(entry.severity)"
        >
          <div class="ea-stack">
            <div class="ea-row">
              <strong class="ea-value ea-dot">{{ t(entry.severity) }}</strong>
              <strong>{{ t(entry.code) }}</strong>
              <span v-if="entry.step" class="ea-muted">{{ entry.step }}</span>
            </div>
            <div v-if="entry.metric" class="ea-row">
              <span :title="entry.metric">{{ metric(entry.metric) }}</span>
              <b :title="entry.value?.toString()">{{
                reading(entry.value, entry.unit)
              }}</b>
              <span class="ea-muted" v-if="entry.threshold != null">
                {{ label('Recorded limit', '原记录要求') }} {{ entry.operator }}
                {{ reading(entry.threshold, entry.unit) }}
              </span>
            </div>
            <div v-if="entry.affectedSteps.length" class="ea-muted">
              {{ label('Affected steps', '受影响步骤') }} ·
              {{ entry.affectedSteps.join(' → ') }}
            </div>
            <div class="qa-origin">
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
            <strong>{{ label('Evidence to check', '核查依据') }}</strong>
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
      <p v-else class="qa-note">
        {{
          label(
            'No matching findings. Check evidence coverage separately.',
            '没有匹配的问题。请结合证据覆盖情况判断。',
          )
        }}
      </p>
    </section>
    <section class="ea-card">
      <div class="ea-toolbar">
        <h3>{{ label('Measured step costs', '步骤实测开销') }}</h3>
        <button
          type="button"
          class="ea-btn qa-primary"
          data-action="resources"
          @click="emit('select', 'resources')"
        >
          {{ label('View project history & estimates', '查看项目历史与资源预估') }} →
        </button>
      </div>
      <span class="ea-muted">
        {{ label('Recorded steps', '步骤记录') }} {{ report.history.steps.length }} ·
        {{ label('Verified peers', '已验证可比的工作区') }}
        {{ report.history.workspaces.filter((w) => w.match === 'verified').length }}
      </span>
      <dl class="qa-summary qa-divider" v-if="longest || largest">
        <div class="qa-metric" data-resource="elapsed">
          <dt>{{ label('Longest step in this workspace', '本工作区实测耗时最长') }}</dt>
          <dd v-if="longest" :title="longest.amount + ' s'">
            <strong>{{ duration(longest.amount) }}</strong> · {{ longest.step }}
          </dd>
          <dd v-else>—</dd>
        </div>
        <div class="qa-metric" data-resource="memory">
          <dt>
            {{ label('Highest peak RSS in this workspace', '本工作区实测内存峰值') }}
          </dt>
          <dd v-if="largest" :title="largest.amount + ' MiB'">
            <strong>{{ formatValue(largest.amount, 'MiB') }}</strong> · {{ largest.step }}
          </dd>
          <dd v-else>—</dd>
        </div>
      </dl>
      <p v-if="report.history.sampled === 1" class="ea-muted">
        {{
          label(
            'Single workspace reference. More comparable runs are needed to estimate variability.',
            '目前仅有一个工作区作为参考。增加可比实测后，可判断耗时和内存的波动范围。',
          )
        }}
      </p>
      <div v-if="changed.length" class="qa-tags">
        <span
          >{{ label('Parameter overrides or conflicts', '覆盖或来源冲突的参数') }} ·
          {{ changed.length }}</span
        >
        <RecordedParameter
          v-for="row of changed.slice(0, 4)"
          :key="row.key"
          :name="row.key"
          :record="row"
          :locale="locale"
          @inspect="emit('select', 'parameters', $event)"
        />
      </div>
    </section>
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
        <dd>{{ scope.startStep ?? '—' }} → {{ scope.endStep ?? '—' }}</dd>
        <template v-for="[name, steps] of spanRows" :key="name">
          <dt>{{ name }}</dt>
          <dd>{{ steps.join(' → ') || '—' }}</dd>
        </template>
        <template v-if="scope.failedStep || scope.failureKind">
          <dt>{{ label('First failure', '首次失败') }}</dt>
          <dd>{{ [scope.failedStep, scope.failureKind].filter(Boolean).join(' · ') }}</dd>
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
            <span>{{ issue.step }}</span>
            <span class="qa-source">{{ issue.source }}</span>
          </div>
        </div>
        <dl class="qa-steps">
          <dt>{{ label('Evidence coverage', '证据覆盖') }}</dt>
          <dd>{{ t(report.states.evidence) }}</dd>
          <dt>{{ label('Analysis version', '分析版本') }}</dt>
          <dd class="qa-source">{{ report.analysisVersion }}</dd>
          <dt>{{ label('Comparison rules', '对照规则版本') }}</dt>
          <dd>{{ report.comparison.ruleVersion }}</dd>
          <dt>{{ label('Data digest', '数据指纹') }}</dt>
          <dd class="qa-source">{{ report.comparison.dataDigest }}</dd>
          <dt>{{ label('Policy digest', '策略指纹') }}</dt>
          <dd class="qa-source">{{ report.comparison.policyDigest }}</dd>
        </dl>
      </div>
    </details>
  </div>
</template>

<style scoped>
.qa-links {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(126px, 100%), 1fr));
  gap: 8px;
}
.qa-links button {
  text-align: start;
  padding: 11px 14px;
}
.qa-finding {
  display: grid;
  grid-template-columns: minmax(0, 3fr) minmax(170px, 2fr);
  gap: 12px;
}
.qa-origin {
  display: flex;
  flex-wrap: wrap;
  gap: 3px 12px;
  font-size: 11px;
  color: var(--text-secondary);
}
.qa-finding .ea-link {
  max-width: 100%;
  text-align: start;
  overflow-wrap: anywhere;
}
.qa-finding .ea-stack {
  gap: 4px;
}
@container analysis (max-width: 540px) {
  .qa-finding {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
