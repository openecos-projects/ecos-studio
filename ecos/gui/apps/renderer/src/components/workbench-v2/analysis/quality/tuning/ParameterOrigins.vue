<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { computed, ref, watch } from 'vue'
import { catalogPreviewAvailable, type TuningProps } from './tuningModel'
import { useTuningLabels } from './tuningLabels'
import ParameterSupport from './ParameterSupport.vue'

const props = defineProps<
  Pick<TuningProps, 'locale' | 'report'> & {
    disabled: boolean
    focus?: { key: string }
  }
>()
const emit = defineEmits<{ add: [key: string] }>()
const { t, term, value } = useTuningLabels(props)
const search = ref('')
const status = ref('')
const native = ref('')
const key = ref('')
const parameters = computed(() => props.report.parameters)
const states = computed(() => [...new Set(parameters.value.records.map((r) => r.status))])
const supportStates = computed(() => [
  ...new Set(
    parameters.value.records.flatMap((r) => (r.support ? [r.support.native] : [])),
  ),
])
const rows = computed(() => {
  const text = search.value.trim().toLowerCase()
  return parameters.value.records.filter(
    (r) =>
      (!status.value || r.status === status.value) &&
      (!native.value || r.support?.native === native.value) &&
      (r.key.toLowerCase().includes(text) ||
        [r.step, r.firstAffected, ...(r.recordedAt ?? [])].some(
          (step) =>
            step &&
            (step.toLowerCase().includes(text) ||
              stepTitleFor(step).toLowerCase().includes(text)),
        )),
  )
})
const selected = computed(
  () => rows.value.find((r) => r.key === key.value) ?? rows.value[0],
)
const sources = computed(
  () =>
    [
      [t('Default', '默认值'), 'default'],
      [t('Project', '项目值'), 'project'],
      [t('At creation', '创建时'), 'creation'],
      [t('Current workspace', '当前工作区'), 'current'],
      [t('Step resolution', '步骤解析值'), 'resolved'],
      [t('Generated config', '生成配置'), 'config'],
    ] as const,
)

watch(
  () => props.focus,
  (focus) => {
    if (focus) {
      key.value = focus.key
      search.value = focus.key
      status.value = ''
      native.value = ''
    }
  },
  { immediate: true },
)

function clear() {
  search.value = ''
  status.value = ''
  native.value = ''
  key.value = ''
}
</script>

<template>
  <section class="ea-card">
    <header class="ea-toolbar">
      <h3>
        {{ t('Parameter sources', '参数来源') }} · {{ rows.length }} /
        {{ parameters.records.length }}
      </h3>
      <span v-if="!parameters.complete" class="ea-pill" data-tone="warn">
        {{ t('Incomplete snapshot', '快照不完整') }}
      </span>
    </header>
    <div v-if="parameters.reasons.length" class="ea-muted">
      {{ parameters.reasons.map(term).join(' · ') }}
    </div>
    <div class="ea-row">
      <input
        v-model="search"
        class="qt-input qt-grow"
        type="search"
        :placeholder="t('Find a parameter or step', '筛选参数名或步骤')"
        :aria-label="t('Find a parameter or step', '筛选参数名或步骤')"
      />
      <select
        v-model="status"
        class="qt-input"
        :aria-label="t('Parameter status', '参数状态')"
      >
        <option value="">{{ t('All states', '全部状态') }}</option>
        <option v-for="state in states" :key="state" :value="state">
          {{ term(state) }}
        </option>
      </select>
      <select
        v-if="supportStates.length"
        v-model="native"
        class="qt-input"
        :aria-label="t('Native support', '原生工具支持')"
      >
        <option value="">{{ t('All native support states', '全部原生支持状态') }}</option>
        <option v-for="state in supportStates" :key="state" :value="state">
          {{ term('native_' + state) }}
        </option>
      </select>
      <button class="ea-link" type="button" @click="clear">
        {{ t('Reset filter', '重置筛选') }}
      </button>
    </div>
    <div v-if="!selected" class="ea-muted">
      {{ t('No matching parameters.', '暂无匹配参数。') }}
    </div>
    <template v-else>
      <div class="ea-row">
        <select
          class="qt-input qt-grow"
          :value="selected.key"
          :aria-label="t('Catalog parameter', '目录参数')"
          @change="key = ($event.target as HTMLSelectElement).value"
        >
          <option v-for="row in rows" :key="row.key" :value="row.key">
            {{ row.key }} · {{ term(row.status) }}
          </option>
        </select>
        <button
          class="ea-btn"
          type="button"
          :disabled="disabled || !catalogPreviewAvailable(selected)"
          @click="emit('add', selected.key)"
        >
          + {{ t('Add to draft', '加入草稿') }}
        </button>
      </div>
      <div class="ea-row">
        <strong
          ><code>{{ selected.key }}</code></strong
        >
        <span>{{ selected.type }} {{ selected.unit }}</span>
        <span v-if="selected.range">
          {{ t('Range', '范围') }} {{ selected.range[0] }} –
          {{ selected.range[1] ?? '∞' }}
        </span>
        <span v-if="selected.choices?.length"
          >{{ t('Options', '可选值') }} · {{ selected.choices.join(', ') }}</span
        >
        <span v-if="selected.outputOnly" class="ea-pill">{{
          t('Output only', '仅影响输出')
        }}</span>
        <span v-if="selected.step"
          >{{ t('Scope', '作用域') }} · {{ stepTitleFor(selected.step) }}</span
        >
        <span v-if="selected.firstAffected"
          >{{ t('First affected step', '最早影响') }} ·
          {{ stepTitleFor(selected.firstAffected) }}</span
        >
      </div>
      <div class="qt-sources">
        <div v-for="[label, field] in sources" :key="field">
          <span class="qt-note">{{ label }}</span>
          <code>{{ value(selected[field]) }}</code>
        </div>
      </div>
      <div v-if="selected.drift?.length" class="ea-note" data-tone="warn">
        {{ selected.drift.map(term).join(' · ') }}
      </div>
      <ParameterSupport
        v-if="selected.support"
        :locale="locale"
        :support="selected.support"
      />
      <div class="ea-muted">
        {{ t('Source', '来源') }} · {{ term(selected.source) }}
        <span v-if="selected.recordedAt?.length">
          · {{ t('Recorded by', '记录步骤') }}
          {{ selected.recordedAt.map(stepTitleFor).join(', ') }}</span
        >
        <span class="qt-note">
          {{
            t(
              'A dash marks missing data. The tool’s final setting cannot be confirmed from generated configuration alone.',
              '横杠表示未记录。仅凭生成配置，无法确认工具最终采用值。',
            )
          }}
        </span>
      </div>
    </template>
  </section>
</template>
<style scoped>
.qt-sources {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 6px;
}
.qt-sources > div {
  border: 1px solid var(--border-subtle);
  border-radius: 6px;
  padding: 6px 9px;
}
.qt-sources code {
  white-space: pre-wrap;
}
@container analysis (max-width: 800px) {
  .qt-sources {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@container analysis (max-width: 470px) {
  .qt-sources {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
