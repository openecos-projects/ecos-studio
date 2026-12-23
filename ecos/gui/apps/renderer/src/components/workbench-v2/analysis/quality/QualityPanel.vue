<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useAnalysisI18n } from '../analysisI18n'
import { useQualityReport, type QualitySource } from './useQualityReport'
import QualityDiagnostics from './QualityDiagnostics.vue'
import QualityTiming from './QualityTiming.vue'
import QualityPhysical from './QualityPhysical.vue'
import QualityPower from './QualityPower.vue'
import QualityStages from './QualityStages.vue'
import QualityTuning from './tuning/QualityTuning.vue'
import type { TuningSection, EvidencePage } from './tuning/tuningModel'
import '../analysisTheme.css'
import './qualityTheme.css'

const sections = ['comparison', 'resources', 'parameters'] as const
const evidencePages = ['diagnostics', 'timing', 'physical', 'power', 'stages'] as const
type Page = TuningSection | EvidencePage

const props = defineProps<{
  source: QualitySource
  revision?: number
  initialSection?: TuningSection
}>()
const emit = defineEmits<{ overview: [] }>()
const { locale: language } = useAnalysisI18n()
const locale = computed(() => (language.value === 'zh-CN' ? 'zh' : 'en'))
const label = (en: string, zh: string) => (locale.value === 'zh' ? zh : en)
const title = computed(() => label('Project tuning', '项目调优'))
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

// Keep the last active form mounted while inspecting its source evidence.
const section = ref<TuningSection>(props.initialSection ?? 'comparison')
const evidence = ref<EvidencePage>()
const page = computed(() => evidence.value ?? section.value)
const pageTitle = computed(() => ({
  comparison: label('Goals & guidance', '目标与建议'),
  resources: label('History & resources', '项目历史与资源'),
  parameters: label('Parameter preview', '调参预览'),
  diagnostics: label('Constraints', '调优约束'),
  timing: label('Timing paths', '时序路径'),
  physical: label('Physical checks', '物理验证'),
  power: label('Power & EMIR', '功耗与 EMIR'),
  stages: label('Stage trends', '阶段演进'),
}))
const focusKey = ref<string>()
const physicalCheck = ref<'drc' | 'lvs'>()
const timingCheck = ref<'setup' | 'hold'>()
const navigation = ref<HTMLElement>()
function select(tab: Page, key?: string) {
  focusKey.value = tab === 'parameters' ? key : undefined
  physicalCheck.value = key === 'drc' || key === 'lvs' ? key : undefined
  timingCheck.value = key === 'setup' || key === 'hold' ? key : undefined
  if (tab === 'comparison' || tab === 'parameters' || tab === 'resources') {
    section.value = tab
    evidence.value = undefined
  } else {
    evidence.value = tab
  }
}
watch(
  () => props.initialSection,
  (tab) => select(tab ?? 'comparison'),
)
watch(page, () => navigation.value?.scrollIntoView?.({ block: 'nearest' }), {
  flush: 'post',
})

const errorText = computed(() => ({
  access: label(
    'This workspace is no longer available to your session.',
    '当前会话已无法访问这个工作区。',
  ),
  unsupported: label(
    'This ECC runtime does not support project tuning. Use the engineering overview or upgrade ECC.',
    '当前 ECC 版本不支持项目调优。可返回工程总览，或升级 ECC 后重试。',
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
</script>

<template>
  <section class="ea-view qa-workbench" :aria-label="title">
    <header class="ea-toolbar qa-header">
      <div class="qa-identity">
        <div class="ea-row">
          <h2 class="qa-heading">{{ title }}</h2>
          <template v-if="report">
            <span class="qa-baseline">
              {{ report.workspaceId }} · {{ label('Revision', '版本') }}
              {{ report.workspaceRevision }}
            </span>
            <span class="ea-muted">
              {{ label('Project sample', '项目样本') }}
              {{ report.history.sampled }} / {{ report.history.total }}
              {{ label('workspaces, including this one', '个工作区（含当前）') }}
            </span>
          </template>
        </div>
        <p class="ea-muted">
          {{
            label(
              'Preview only. No parameter changes or runs. See QoR for scores and the original checks for signoff.',
              '仅预览调优方案，不修改参数或运行流程。评分见 QoR，签核请核对原始检查记录。',
            )
          }}
        </p>
      </div>
      <div class="ea-row">
        <button
          v-if="report"
          type="button"
          class="ea-link"
          data-action="qor"
          @click="emit('overview')"
        >
          {{ label('View QoR', '查看 QoR') }} →
        </button>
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
      <button v-if="!report" type="button" class="ea-btn" @click="emit('overview')">
        {{ label('Engineering overview', '返回工程总览') }}
      </button>
    </div>
    <template v-if="report">
      <div ref="navigation" class="ea-toolbar qa-navigation">
        <div class="ea-tabs qa-main" role="group" :aria-label="title">
          <button
            v-for="tab of sections"
            :key="tab"
            type="button"
            :data-quality-tab="tab"
            :aria-pressed="tab === page"
            @click="select(tab)"
          >
            {{ pageTitle[tab] }}
          </button>
        </div>
        <div class="qa-evidence" role="group" :aria-label="label('Evidence', '证据')">
          <span class="qa-kicker">{{ label('Evidence', '依据') }}</span>
          <button
            v-for="tab of evidencePages"
            :key="tab"
            type="button"
            class="ea-link"
            :data-quality-tab="tab"
            :aria-pressed="tab === page"
            @click="select(tab)"
          >
            {{ pageTitle[tab] }}
            <span v-if="tab === 'diagnostics' && report.findings.length">
              · {{ report.findings.length }}</span
            >
          </button>
        </div>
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
        @overview="emit('overview')"
      />
      <QualityTiming
        v-if="page === 'timing'"
        :timing="report.timing"
        :initial-check="timingCheck"
        :comparison="report.comparison"
        :locale="locale"
        :disabled="locked || locating"
        @locate="locate"
      />
      <QualityPhysical
        v-if="page === 'physical'"
        :physical="report.evidence.physical"
        :initial-check="physicalCheck"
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
        v-show="!evidence"
        :report="report"
        :request="request"
        :pending="locked"
        :stale="error === 'stale'"
        :locale="locale"
        :section="section"
        :focus-key="focusKey"
        @update:section="select"
        @evidence="select"
        @preview="preview"
      />
    </template>
  </section>
</template>

<style scoped>
.qa-identity {
  display: grid;
  gap: 4px;
}
.qa-baseline {
  padding: 2px 7px;
  background: var(--bg-tertiary);
  border-radius: 5px;
  font-weight: 550;
}
.qa-navigation {
  scroll-margin-block-start: 14px;
}
.qa-main button {
  font-weight: 650;
  padding: 5px 12px;
}
.qa-evidence {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
}
.qa-evidence .qa-kicker {
  border-inline-end: 1px solid var(--border-color);
  padding-inline-end: 10px;
  margin-inline-end: 3px;
}
.qa-evidence button {
  padding: 5px 8px;
  color: var(--text-secondary);
}
.qa-evidence button[aria-pressed='true'] {
  font-weight: 650;
  color: var(--accent-ink);
  background: var(--accent-soft);
}
@container analysis (max-width: 610px) {
  .qa-header {
    align-items: start;
  }
  .qa-main {
    display: grid;
    width: 100%;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    align-items: stretch;
  }
  .qa-main button,
  .qa-evidence button {
    padding-inline: 5px;
  }
  .qa-evidence .qa-kicker {
    display: none;
  }
}
</style>
