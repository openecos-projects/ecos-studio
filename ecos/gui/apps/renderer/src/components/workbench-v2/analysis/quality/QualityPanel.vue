<script setup lang="ts">
import { computed, ref } from 'vue'
import { useAnalysisI18n } from '../analysisI18n'
import { qualityLabel, qualityTone } from './qualityLabels'
import { useQualityReport, type QualitySource } from './useQualityReport'
import QualityDiagnostics from './QualityDiagnostics.vue'
import QualityTiming from './QualityTiming.vue'
import QualityPhysical from './QualityPhysical.vue'
import QualityPower from './QualityPower.vue'
import QualityStages from './QualityStages.vue'
import QualityTuning from './tuning/QualityTuning.vue'
import '../analysisTheme.css'
import './qualityTheme.css'

const props = defineProps<{
  source: QualitySource
  revision?: number
}>()
const emit = defineEmits<{ overview: [] }>()
const { locale: language } = useAnalysisI18n()
const locale = computed(() => (language.value === 'zh-CN' ? 'zh' : 'en'))
const label = (en: string, zh: string) => (locale.value === 'zh' ? zh : en)
const t = (code: string) => qualityLabel(locale.value, code)
const {
  report,
  request,
  pending,
  error,
  refresh,
  preview,
  locate,
  locating,
  locationError,
} = useQualityReport(props.source, props.revision)
const pages = ['diagnostics', 'timing', 'physical', 'power', 'stages', 'tuning'] as const
type Page = (typeof pages)[number]
const page = ref<Page>('diagnostics')
const pageTitle = computed(() => ({
  diagnostics: label('Findings', '诊断'),
  timing: label('Timing paths', '时序路径'),
  physical: label('Physical checks', '物理验证'),
  power: label('Power & EMIR', '功耗与 EMIR'),
  stages: label('Stage trends', '阶段演进'),
  tuning: label('Project history & tuning', '项目历史与调参'),
}))
const focusKey = ref<string>()
const tuningMounted = ref(false)
function select(tab: Page, key?: string) {
  page.value = tab
  focusKey.value = key
  if (tab === 'tuning') tuningMounted.value = true
}
const errorText = computed(() => ({
  access: label(
    'This workspace is no longer available to your session.',
    '当前会话已无法访问这个工作区。',
  ),
  unsupported: label(
    'This ECC runtime does not support chip quality reports. Use the engineering overview or upgrade ECC.',
    '当前 ECC 版本未提供芯片质量报告。可返回工程总览，或升级 ECC 后重试。',
  ),
  stale: label(
    'The workspace changed. Refresh the baseline before previewing edits.',
    '工作区已更新。请刷新基线后重新预览修改。',
  ),
  invalid: label(
    'Check the baseline, parameter names, values and goal units.',
    '请核对基线、参数名、取值与目标单位。',
  ),
  timeout: label(
    'Reading the report timed out. Retry when the workspace is idle.',
    '读取报告超时，请在工作区空闲时重试。',
  ),
  busy: label(
    'Another read is in progress. Try again shortly.',
    '分析正在进行，请稍后重试。',
  ),
  unavailable: label(
    'The report is unavailable. Check workspace access, committed reports and ECC compatibility.',
    '无法读取报告。请检查工作区权限、已保存的结果与 ECC 兼容性。',
  ),
}))
const locked = computed(() => pending.value || error.value === 'stale')
const states = ['execution', 'gate', 'evidence', 'delivery', 'eligibility'] as const
</script>

<template>
  <section class="ea-view qa-workbench" :aria-label="label('Chip quality', '芯片质量')">
    <header class="ea-toolbar">
      <div>
        <h2 class="qa-heading">{{ label('Chip quality', '芯片质量') }}</h2>
        <div v-if="report" class="ea-row ea-muted">
          <b>{{ report.workspaceId }}</b>
          <span>{{ label('Revision', '版本') }} {{ report.workspaceRevision }}</span>
          <span
            >{{ report.scope.startStep ?? '—' }} → {{ report.scope.endStep ?? '—' }}</span
          >
          <span>{{ report.analysisVersion }}</span>
        </div>
      </div>
      <div class="ea-row">
        <span class="ea-muted">{{
          label('Read only · no reruns', '只读分析 · 不触发重跑')
        }}</span>
        <button
          type="button"
          class="ea-btn"
          data-action="refresh"
          :disabled="pending"
          @click="refresh"
        >
          {{ label('Refresh', '刷新') }}
        </button>
      </div>
    </header>
    <div v-if="pending" class="qa-note" role="status">
      {{
        report
          ? label('Updating the preview…', '正在更新预览…')
          : label(
              'Reading saved results and project history…',
              '正在读取已有结果和项目历史…',
            )
      }}
    </div>
    <div v-if="error" class="ea-note qa-alert" data-tone="warn" role="alert">
      <div>
        {{ errorText[error] }}
        <strong v-if="report">{{
          label('Showing the last successful report.', '下方保留上一次成功读取的报告。')
        }}</strong>
      </div>
      <button type="button" class="ea-btn" @click="emit('overview')">
        {{ label('Engineering overview', '返回工程总览') }}
      </button>
    </div>
    <template v-if="report">
      <dl class="qa-states">
        <div
          v-for="name of states"
          :key="name"
          :data-state="name"
          :data-tone="qualityTone(report.states[name])"
        >
          <dt>{{ t(name) }}</dt>
          <dd class="ea-value ea-dot">{{ t(report.states[name]) }}</dd>
        </div>
      </dl>
      <div
        class="ea-tabs qa-pages"
        role="group"
        :aria-label="label('Quality report sections', '质量报告分区')"
      >
        <button
          v-for="tab of pages"
          :key="tab"
          type="button"
          :data-quality-tab="tab"
          :aria-pressed="tab === page"
          @click="select(tab)"
        >
          {{ pageTitle[tab] }}
          <span v-if="tab === 'tuning'"> · {{ report.history.sampled }}</span>
        </button>
      </div>
      <div
        v-if="locationError && (page === 'timing' || page === 'physical')"
        class="ea-note"
        data-tone="warn"
        role="alert"
      >
        {{
          label(
            'Layout mapping is unavailable. Review the report evidence below.',
            '版图映射不可用，请查看下方报告证据。',
          )
        }}
      </div>
      <QualityDiagnostics
        v-if="page === 'diagnostics'"
        :report="report"
        :locale="locale"
        @select="select"
      />
      <QualityTiming
        v-if="page === 'timing'"
        :timing="report.timing"
        :comparison="report.comparison"
        :locale="locale"
        :disabled="locked || locating"
        @locate="locate"
      />
      <QualityPhysical
        v-if="page === 'physical'"
        :physical="report.evidence.physical"
        :locale="locale"
        :disabled="locked || locating"
        @locate="locate"
      />
      <QualityPower
        v-if="page === 'power'"
        :power="report.evidence.power"
        :locale="locale"
      />
      <QualityStages
        v-if="page === 'stages'"
        :evidence="report.evidence"
        :locale="locale"
      />
      <QualityTuning
        v-if="tuningMounted"
        v-show="page === 'tuning'"
        :report="report"
        :request="request"
        :pending="locked"
        :locale="locale"
        :focus-key="focusKey"
        @preview="preview"
      />
    </template>
  </section>
</template>

<style scoped>
.qa-states {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  border-radius: 9px;
  border: 1px solid var(--border-color);
  background: var(--bg-secondary);
  padding-block: 10px;
  row-gap: 8px;
}
.qa-states div {
  min-width: 0;
  padding-inline: 14px;
  border-inline-start: 1px solid var(--border-subtle);
}
.qa-states div:first-child {
  border: 0;
}
.qa-states dd {
  font-size: 14px;
  white-space: normal;
  padding-block-start: 2px;
}
.qa-pages button:last-child {
  color: var(--accent-ink);
  margin-inline-start: auto;
  font-weight: 650;
}
@container analysis (max-width: 745px) {
  .qa-states {
    grid-template-columns: repeat(auto-fit, minmax(min(128px, 100%), 1fr));
  }
  .qa-states div {
    border: 0;
  }
  .qa-pages button:last-child {
    margin: 0;
  }
}
</style>
