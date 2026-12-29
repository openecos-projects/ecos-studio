<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { computed, ref, watch } from 'vue'
import type { AnalysisTab } from '../../../workbenchNavigation'
import QualityDiagnostics from '../QualityDiagnostics.vue'
import TuningDecision from './TuningDecision.vue'
import GoalPresets from './GoalPresets.vue'
import {
  buildQuery,
  splitOverride,
  type Query,
  type TuningProps,
  type CanFork,
  type ForkSuggestion,
  type ParameterDraft,
  type EvidencePage,
} from './tuningModel'
import { useTuningLabels } from './tuningLabels'

import ProjectComparison from './ProjectComparison.vue'
import ParameterPreview from './ParameterPreview.vue'
import './tuning.css'

const props = defineProps<TuningProps & { canFork?: CanFork }>()
const emit = defineEmits<{
  preview: [request: Query]
  'navigate-tab': [tab: AnalysisTab]
  'open-project-compare': []
  'open-params-step': [step: string]
  'fork-suggestion': [suggestion: ForkSuggestion]
}>()
const { t, term } = useTuningLabels(props)
const context = computed<TuningProps>(() => ({
  report: props.report,
  locale: props.locale,
  request: props.request,
  stale: props.stale,
  pending: props.pending || !!props.stale,
}))
const error = ref('')
const goalsDirty = ref(false)
const blockers = ref<HTMLDetailsElement>()
const technical = ref<HTMLDetailsElement>()
const manual = ref<InstanceType<typeof ParameterPreview>>()
const goals = ref<HTMLDetailsElement>()
function expand(panel?: HTMLDetailsElement) {
  if (!panel) return
  panel.open = true
  panel.scrollIntoView?.({ block: 'nearest' })
}
function follow(page: EvidencePage | 'parameters' | 'resources', key?: string) {
  if (page === 'diagnostics') return expand(blockers.value ?? technical.value)
  if (page === 'parameters') return inspectOrigin(key)
  if (page === 'resources') return emit('open-project-compare')
  if (page === 'physical' && (key === 'drc' || key === 'lvs'))
    return emit('navigate-tab', 'verification')
  emit('navigate-tab', page === 'stages' ? 'convergence' : page)
}
const focus = ref<{ key: string }>()
const draft = ref<ParameterDraft[]>([])
const replacement = ref<string>()
const previewedSuggestion = ref<string>()
const previousSuggestion = computed(() => {
  const [row, ...others] = draft.value
  if (!row || others.length || row.key + '=' + row.value !== previewedSuggestion.value)
    return false
  const current = props.report.tuning?.selection
  return !current || current.key + '=' + current.to !== previewedSuggestion.value
})

watch(
  () => JSON.stringify(props.request.overrides ?? []),
  () => {
    draft.value = (props.request.overrides ?? []).map(splitOverride)
  },
  { immediate: true },
)
watch(
  draft,
  () => {
    replacement.value = undefined
  },
  { deep: true },
)
watch(
  () => props.report.tuning?.decisionDigest,
  () => {
    replacement.value = undefined
  },
)

function inspectOrigin(key?: string) {
  manual.value?.openManual()
  if (key) focus.value = { key }
}
watch(
  () => props.focusKey,
  (key) => {
    if (key) inspectOrigin(key)
  },
  { immediate: true },
)
// Only an explicit click can preview the decision returned by ECC.
// Never combine the proposed trial with an unrelated manual draft.
function inspectDecision(digest: string, replace = false) {
  const decision = props.report.tuning
  if (
    props.pending ||
    props.stale ||
    !decision?.selection ||
    digest !== decision.decisionDigest
  )
    return
  const { key, to } = decision.selection
  const value = String(to)
  const [first, ...others] = draft.value
  const singleDraft = first && !others.length ? first.key + '=' + first.value : null
  const manualDraft = first && singleDraft !== previewedSuggestion.value
  if (!replace && manualDraft && singleDraft !== key + '=' + value) {
    replacement.value = digest
    return
  }
  replacement.value = undefined
  draft.value = [{ key, value }]
  previewedSuggestion.value = key + '=' + value
  preview({ overrides: [previewedSuggestion.value] })
}

function preview(changes: Query) {
  if (props.pending || props.stale) return
  let query: Query
  try {
    error.value = ''
    query = buildQuery(props.request, changes)
  } catch (e) {
    error.value = e && typeof e === 'object' && 'field' in e ? String(e.field) : 'request'
    return
  }
  emit('preview', query)
}
</script>

<template>
  <div class="qa-tuning ea-stack" :aria-busy="pending" @input="error = ''">
    <GoalPresets v-bind="context" @preview="preview" />
    <TuningDecision
      :report="report"
      :locale="locale"
      :disabled="context.pending || goalsDirty"
      :stale="stale"
      :can-fork="canFork"
      @inspect="inspectDecision"
      @origin="inspectOrigin"
      @evidence="follow"
      @goals="expand(goals)"
      @compare="emit('open-project-compare')"
      @open-params-step="emit('open-params-step', $event)"
      @fork-suggestion="emit('fork-suggestion', $event)"
    />
    <div v-if="goalsDirty" class="ea-note" data-tone="warn">
      {{ t('Custom goals have unsaved edits.', '自定义目标尚未更新。') }}
      <button type="button" class="ea-link" @click="expand(goals)">
        {{ t('Review edits', '查看编辑') }} →
      </button>
    </div>
    <div v-if="error" role="alert" class="ea-note" data-tone="bad">
      {{ t('Check the format and length of', '请核对格式和长度') }} ·
      {{ term('field_' + error) }}
    </div>
    <div v-if="previousSuggestion" role="status" class="ea-note" data-tone="warn">
      {{
        t(
          'This draft comes from an earlier suggestion. ECC no longer selects it for the current goals and evidence.',
          '已保留先前的预览草稿。按当前目标与证据，ECC 已不再建议这项改动。',
        )
      }}
    </div>
    <ParameterPreview
      v-bind="context"
      :selection="focus"
      v-model:draft="draft"
      :replacement="replacement"
      @accept="inspectDecision($event, true)"
      @dismiss="replacement = undefined"
      @preview="preview"
      @resource="emit('open-project-compare')"
      @open-params-step="emit('open-params-step', $event)"
      ref="manual"
    />
    <details
      v-if="report.findings.length"
      ref="blockers"
      class="ea-card qt-disclosure"
      :class="{ 'qt-blocked': report.tuning?.action === 'resolve_blockers' }"
    >
      <summary>
        {{ t('Current blockers and constraints', '当前阻塞项与调优约束') }} ·
        {{ report.findings.length }}
      </summary>
      <QualityDiagnostics
        :report="report"
        :locale="locale"
        @select="follow"
        @overview="emit('navigate-tab', 'overview')"
      />
    </details>
    <details ref="goals" class="ea-card qt-disclosure qt-goals">
      <summary>
        {{ t('Custom goals, constraints and baseline', '自定义目标、约束与对照基线') }}
      </summary>
      <ProjectComparison
        v-bind="context"
        @preview="preview"
        @dirty="goalsDirty = $event"
      />
    </details>
    <details ref="technical" class="ea-card qt-disclosure">
      <summary>
        {{ t('Rule versions and technical diagnostics', '规则版本与技术诊断详情') }}
      </summary>
      <div class="ea-stack">
        <div>
          {{ report.workspaceId }} · {{ t('Revision', '版本') }}
          {{ report.workspaceRevision }} · {{ t('Project sample', '项目样本') }}
          {{ report.history.sampled }} / {{ report.history.total }}
        </div>
        <div v-if="report.tuning">
          {{ t('ECC decision', 'ECC 建议') }} · {{ report.tuning.ruleVersion }} ·
          <code>{{ report.tuning.decisionDigest }}</code>
        </div>
        <div>
          {{ t('Measurements', '实测数据') }} · {{ report.comparison.ruleVersion }} ·
          <code>{{ report.comparison.dataDigest }}</code>
        </div>
        <div>
          {{ t('Policy', '目标策略') }} ·
          <code>{{ report.comparison.policyDigest }}</code>
        </div>
        <div v-for="(issue, i) in report.issues" :key="i">
          {{ term(issue.code) }} · {{ stepTitleFor(issue.step) }} · {{ issue.source }}
        </div>
      </div>
    </details>
  </div>
</template>
