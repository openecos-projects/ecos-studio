<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AnalysisSubTabs from '../../AnalysisSubTabs.vue'
import {
  buildQuery,
  splitOverride,
  type Query,
  type TuningProps,
  type TuningSection,
  type ParameterDraft,
  type EvidencePage,
} from './tuningModel'
import { useTuningLabels } from './tuningLabels'
import ResourceHistory from './ResourceHistory.vue'
import ProjectComparison from './ProjectComparison.vue'
import ParameterPreview from './ParameterPreview.vue'
import './tuning.css'

const props = defineProps<TuningProps & { section?: TuningSection }>()
const emit = defineEmits<{
  preview: [request: Query]
  'update:section': [value: TuningSection]
  evidence: [page: EvidencePage]
}>()
const { t, term } = useTuningLabels(props)
const context = computed<TuningProps>(() => ({
  report: props.report,
  locale: props.locale,
  request: props.request,
  stale: props.stale,
  pending: props.pending || !!props.stale,
}))
const tabs = computed(
  () =>
    [
      { id: 'comparison', label: t('Goals and guidance', '目标与建议') },
      { id: 'resources', label: t('History and resources', '项目历史与资源') },
      { id: 'parameters', label: t('Parameter preview', '调参预览') },
    ] as const,
)
const localSection = ref<TuningSection>('comparison')
const section = computed(() => props.section ?? localSection.value)
const error = ref('')
const baseline = ref<{ id: string }>()
const resource = ref<{ step: string }>()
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

function select(value: TuningSection) {
  localSection.value = value
  if (props.section !== value) emit('update:section', value)
}

watch(section, () => {
  error.value = ''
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
  if (!key) return
  focus.value = { key }
  select('parameters')
}

watch(() => props.focusKey, inspectOrigin, { immediate: true })

function inspectResource(step: string) {
  resource.value = { step }
  select('resources')
}

function compare(id: string) {
  baseline.value = { id }
  select('comparison')
}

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
  inspectOrigin(key)
  const [first, ...others] = draft.value
  if (
    !replace &&
    first &&
    (others.length || first.key !== key || first.value !== value)
  ) {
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
    <header v-if="!props.section" class="ea-toolbar">
      <AnalysisSubTabs
        :model-value="section"
        :options="tabs"
        @update:model-value="select"
      />
      <span class="ea-muted">
        {{ t('History includes the current workspace.', '历史范围包含当前工作区。') }}
      </span>
    </header>
    <div v-if="error" role="alert" class="ea-note" data-tone="bad">
      {{ t('Check the format and length of', '请核对格式和长度') }} ·
      {{ term('field_' + error) }}
    </div>
    <div
      v-if="section === 'parameters' && previousSuggestion"
      role="status"
      class="ea-note ea-toolbar"
      data-tone="warn"
    >
      <span>{{
        t(
          'This draft comes from an earlier suggestion. ECC no longer selects it for the current goals and evidence.',
          '已保留先前的预览草稿。按当前目标与证据，ECC 已不再建议这项改动。',
        )
      }}</span>
      <button type="button" class="ea-link" @click="select('comparison')">
        {{ t('Review current guidance', '查看当前建议') }}
      </button>
    </div>
    <KeepAlive>
      <ResourceHistory
        v-if="section === 'resources'"
        v-bind="context"
        @compare="compare"
        :selection="resource"
        @preview="preview"
      />
      <ProjectComparison
        v-else-if="section === 'comparison'"
        v-bind="context"
        :baseline="baseline"
        @inspect="inspectDecision"
        @origin="inspectOrigin"
        @evidence="emit('evidence', $event)"
        @preview="preview"
      />
      <ParameterPreview
        v-else
        v-bind="context"
        :selection="focus"
        v-model:draft="draft"
        :replacement="replacement"
        @accept="inspectDecision($event, true)"
        @dismiss="replacement = undefined"
        @preview="preview"
        @resource="inspectResource"
      />
    </KeepAlive>
  </div>
</template>
