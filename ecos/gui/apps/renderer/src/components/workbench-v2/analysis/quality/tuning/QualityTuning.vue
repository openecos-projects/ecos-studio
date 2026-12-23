<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AnalysisSubTabs from '../../AnalysisSubTabs.vue'
import { buildQuery, type Query, type TuningProps, type Experiment } from './tuningModel'
import { useTuningLabels } from './tuningLabels'
import ResourceHistory from './ResourceHistory.vue'
import ProjectComparison from './ProjectComparison.vue'
import ParameterPreview from './ParameterPreview.vue'
import './tuning.css'

const props = defineProps<TuningProps>()
const emit = defineEmits<{ preview: [request: Query] }>()
const { t, term } = useTuningLabels(props)
const tabs = computed(
  () =>
    [
      { id: 'resources', label: t('Step resources', '步骤资源') },
      { id: 'comparison', label: t('PPA comparison', 'PPA 对照') },
      { id: 'parameters', label: t('Parameter preview', '调参预览') },
    ] as const,
)
const section = ref<string>('resources')
const error = ref('')
const baseline = ref<{ id: string }>()
const resource = ref<{ step: string }>()
const focus = ref<{ key: string; experiment?: Experiment }>()

watch(
  () => props.focusKey,
  (key) => {
    if (key) {
      focus.value = { key }
      section.value = 'parameters'
    }
  },
  { immediate: true },
)

function inspectResource(step: string) {
  resource.value = { step }
  section.value = 'resources'
}

function compare(id: string) {
  baseline.value = { id }
  section.value = 'comparison'
}

function draft(experiment: Experiment) {
  focus.value = { key: experiment.key, experiment }
  section.value = 'parameters'
}

function preview(changes: Query) {
  if (props.pending) return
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
    <header class="ea-toolbar">
      <AnalysisSubTabs
        v-model="section"
        :options="tabs"
        @update:model-value="error = ''"
      />
      <span class="ea-muted">
        {{ t('History includes the current workspace.', '历史范围包含当前工作区。') }}
      </span>
    </header>
    <div v-if="error" role="alert" class="ea-note" data-tone="bad">
      {{ t('Check the format and length of', '请核对格式和长度') }} ·
      {{ term('field_' + error) }}
    </div>
    <KeepAlive>
      <ResourceHistory
        v-if="section === 'resources'"
        v-bind="props"
        @compare="compare"
        :selection="resource"
        @preview="preview"
      />
      <ProjectComparison
        v-else-if="section === 'comparison'"
        v-bind="props"
        :baseline="baseline"
        @draft="draft"
        @preview="preview"
      />
      <ParameterPreview
        v-else
        v-bind="props"
        :selection="focus"
        @preview="preview"
        @resource="inspectResource"
      />
    </KeepAlive>
  </div>
</template>
