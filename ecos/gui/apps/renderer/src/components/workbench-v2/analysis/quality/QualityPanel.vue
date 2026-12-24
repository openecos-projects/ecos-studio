<script setup lang="ts">
import { computed } from 'vue'
import type { AnalysisTab } from '../../workbenchNavigation'
import { useAnalysisI18n } from '../analysisI18n'
import { useQualityReport, type QualitySource } from './useQualityReport'
import QualityTuning from './tuning/QualityTuning.vue'
import type { ForkSuggestion, CanFork } from './tuning/tuningModel'
import '../analysisTheme.css'
import './qualityTheme.css'

const props = defineProps<{
  source: QualitySource
  revision?: number
  canFork?: CanFork
}>()
const emit = defineEmits<{
  'navigate-tab': [tab: AnalysisTab]
  'open-project-compare': []
  'open-params-step': [step: string]
  'fork-suggestion': [suggestion: ForkSuggestion]
}>()
const { locale: language } = useAnalysisI18n()
const locale = computed(() => (language.value === 'zh-CN' ? 'zh' : 'en'))
const label = (en: string, zh: string) => (locale.value === 'zh' ? zh : en)
const title = computed(() => label('Tuning advisor', '调参建议'))
const { report, request, pending, error, refresh, preview } = useQualityReport(
  () => props.source,
  props.revision,
)
const errorText = computed(() => ({
  access: label(
    'This workspace is no longer available to your session.',
    '当前会话已无法访问这个工作区。',
  ),
  unsupported: label(
    'This ECC runtime does not support the tuning advisor. Use the engineering overview or upgrade ECC.',
    '当前 ECC 版本不支持调参建议。可返回工程总览，或升级 ECC 后重试。',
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
      <h2 class="qa-heading">{{ title }}</h2>
      <div class="ea-row">
        <button
          type="button"
          class="ea-link"
          data-action="compare"
          @click="emit('open-project-compare')"
        >
          {{ label('Compare workspaces & history', '跨工作区对比与历史') }} →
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
    <p class="ea-muted">
      {{
        label(
          'Preview recommendations and rerun costs from saved measurements before editing parameters or creating a trial workspace.',
          '基于工作区与项目实测，只读预览调参建议与重跑代价，确认后再修改参数或新建候选试跑。',
        )
      }}
    </p>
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
      <button
        v-if="!report"
        type="button"
        class="ea-btn"
        @click="emit('navigate-tab', 'overview')"
      >
        {{ label('Engineering overview', '返回工程总览') }}
      </button>
    </div>
    <QualityTuning
      v-if="report"
      :report="report"
      :request="request"
      :pending="locked"
      :stale="error === 'stale'"
      :can-fork="error ? undefined : canFork"
      :locale="locale"
      @navigate-tab="emit('navigate-tab', $event)"
      @open-project-compare="emit('open-project-compare')"
      @open-params-step="emit('open-params-step', $event)"
      @fork-suggestion="emit('fork-suggestion', $event)"
      @preview="preview"
    />
  </section>
</template>
