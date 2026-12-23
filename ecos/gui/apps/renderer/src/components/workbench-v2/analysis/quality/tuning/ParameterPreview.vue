<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import PreviewCost from './PreviewCost.vue'
import {
  limits,
  catalogPreviewAvailable,
  splitOverride,
  type ParameterDraft,
  type Query,
  type TuningProps,
} from './tuningModel'
import { useTuningLabels } from './tuningLabels'
import ParameterOrigins from './ParameterOrigins.vue'

const props = defineProps<
  TuningProps & { selection?: { key: string }; replacement?: string }
>()
const emit = defineEmits<{
  preview: [changes: Query]
  resource: [step: string]
  accept: [digest: string]
  dismiss: []
}>()
const { t, term, value } = useTuningLabels(props)
const catalogId = useId()
const catalog = computed(
  () => new Map(props.report.parameters.records.map((row) => [row.key, row])),
)
const preview = computed(() => props.report.parameters.preview)
const draftOptions = computed(() =>
  props.report.parameters.records.filter(catalogPreviewAvailable),
)
const focus = ref<{ key: string }>()
const draft = defineModel<ParameterDraft[]>('draft', { required: true })
const confirmed = computed(() => JSON.stringify(props.request.overrides ?? []))
const entries = computed(() => draft.value.map((row) => row.key.trim() + '=' + row.value))
const dirty = computed(() => confirmed.value !== JSON.stringify(entries.value))
const alternative = computed(() =>
  props.replacement && props.replacement === props.report.tuning?.decisionDigest
    ? props.report.tuning.selection
    : null,
)
const full = computed(() => draft.value.length >= limits.overrides)
const issue = computed(() => {
  const keys = new Set<string>()
  for (const row of draft.value) {
    const key = row.key.trim()
    if (!key || !row.value.trim() || key.includes('=')) return term('malformed_override')
    if (keys.has(key))
      return t('Each parameter can appear once.', '每个参数只能填写一次。')
    if (row.value.trim() === '[redacted]') return term('unsupported_value')
    keys.add(key)
  }
  return ''
})

function reset() {
  draft.value = (props.request.overrides ?? []).map(splitOverride)
}

function changeKey(index: number) {
  draft.value[index].value = ''
}

function remove(index: number) {
  draft.value.splice(index, 1)
}

function add(key = '') {
  if (
    props.pending ||
    full.value ||
    (key && draft.value.some((row) => row.key.trim() === key))
  )
    return
  draft.value.push({ key, value: '' })
}

watch(
  () => props.selection,
  (request) => {
    if (!request) return
    focus.value = { key: request.key }
  },
  { immediate: true },
)

function submit() {
  if (props.pending || issue.value || (!dirty.value && !draft.value.length)) return
  emit('preview', { overrides: entries.value })
}
</script>

<template>
  <div class="ea-stack">
    <div
      v-if="alternative && replacement"
      role="alert"
      class="ea-note ea-stack"
      data-tone="warn"
    >
      <strong>{{ t('Draft kept unchanged', '已保留现有草稿') }}</strong>
      <div>
        {{
          t(
            'Previewing this suggestion will replace every draft entry with',
            '单独预览将替换草稿中的全部条目，仅保留',
          )
        }}
        <code>{{ alternative.key }}={{ value(alternative.to) }}</code>
      </div>
      <div class="ea-row">
        <button type="button" class="ea-btn" @click="emit('dismiss')">
          {{ t('Keep draft', '保留草稿') }}
        </button>
        <button
          type="button"
          class="ea-btn qt-action"
          :disabled="pending || stale"
          @click="emit('accept', replacement)"
        >
          {{ t('Replace draft and preview', '替换草稿并预览') }}
        </button>
      </div>
    </div>
    <ParameterOrigins
      :locale="locale"
      :report="report"
      :focus="focus"
      :disabled="full || pending"
      @add="add"
    />
    <section class="ea-card">
      <header class="ea-toolbar">
        <h3>
          {{ t('Preview draft', '预览草稿') }} · {{ draft.length }} /
          {{ limits.overrides }}
        </h3>
        <span class="ea-muted"
          >{{ t('Based on', '基于') }} {{ report.workspaceId }} · r{{
            report.workspaceRevision
          }}</span
        >
      </header>
      <form @submit.prevent="submit">
        <fieldset :disabled="pending" class="ea-stack">
          <datalist :id="catalogId">
            <option v-for="r in draftOptions" :key="r.key" :value="r.key">
              {{ r.type }} {{ r.unit }}
            </option>
          </datalist>
          <div v-for="(row, i) in draft" :key="i" class="ea-row">
            <input
              v-model="row.key"
              :maxlength="limits.parameterKeyLength"
              :list="catalogId"
              :aria-label="t('Parameter key', '参数名') + ' ' + (i + 1)"
              :placeholder="t('Parameter key', '参数名')"
              class="qt-input qt-grow"
              @input="changeKey(i)"
            />
            <select
              v-if="catalog.get(row.key)?.choices?.length"
              v-model="row.value"
              class="qt-input qt-grow"
              :aria-label="t('Proposed value', '候选值') + ' ' + (i + 1)"
            >
              <option value="" disabled>{{ t('Select a value', '选择候选值') }}</option>
              <option
                v-for="option in catalog.get(row.key)?.choices"
                :key="option"
                :value="option"
              >
                {{ option }}
              </option>
            </select>
            <input
              v-else
              v-model="row.value"
              class="qt-input qt-grow"
              :aria-label="t('Proposed value', '候选值') + ' ' + (i + 1)"
              :placeholder="
                [t('Proposed value', '候选值'), catalog.get(row.key)?.type]
                  .filter(Boolean)
                  .join(' · ')
              "
            />
            <span v-if="catalog.get(row.key)?.unit">{{
              catalog.get(row.key)?.unit
            }}</span>
            <button
              v-if="catalog.has(row.key)"
              type="button"
              class="ea-link"
              @click="focus = { key: row.key }"
            >
              {{ t('Source', '查看来源') }}
            </button>
            <button
              type="button"
              class="ea-link"
              :aria-label="t('Remove parameter', '移除参数') + ' ' + (i + 1)"
              @click="remove(i)"
            >
              {{ t('Remove', '移除') }}
            </button>
          </div>
          <div v-if="issue" role="status" class="ea-muted">{{ issue }}</div>
          <div class="ea-toolbar">
            <button type="button" class="ea-btn" :disabled="full" @click="add()">
              + {{ t('Add parameter', '添加参数') }}
            </button>
            <div class="ea-row">
              <button type="button" class="ea-link" :disabled="!dirty" @click="reset">
                {{ t('Discard edits', '撤销编辑') }}
              </button>
              <button
                class="ea-btn qt-action"
                type="submit"
                :disabled="pending || !!issue || (!dirty && !draft.length)"
              >
                {{
                  !draft.length && dirty
                    ? t('Clear preview', '清除预览')
                    : t('Preview impact', '预览影响')
                }}
              </button>
            </div>
          </div>
        </fieldset>
      </form>
      <div class="ea-muted">
        {{
          t(
            'Preview checks the draft without saving, forking or running any step. Live measurements stay unchanged.',
            '预览只校验草稿，不保存、不派生工作区、不运行步骤。实测结果保持不变。',
          )
        }}
      </div>
    </section>

    <div v-if="dirty" role="status" class="ea-note">
      {{
        t(
          'Preview the edited draft to check its impact.',
          '草稿尚未校验，点击预览查看影响。',
        )
      }}
    </div>
    <section v-else-if="!preview.valid" class="ea-card" role="alert">
      <h3 class="ea-value" data-tone="bad">{{ t('Preview rejected', '预览未通过') }}</h3>
      <div v-for="(err, i) in preview.errors" :key="i">
        <code>{{ err.key }}</code> {{ term(err.code) }} · <code>{{ err.code }}</code>
      </div>
    </section>
    <section v-else-if="preview.changes.length" class="ea-card">
      <h3>{{ t('Validated preview', '预览校验通过') }}</h3>
      <span class="ea-muted">
        {{
          t(
            'The preview checks parameter settings and dependencies. New PPA results require a new measurement.',
            '校验范围为参数设置和流程依赖。调整后的 PPA 需要重新实测。',
          )
        }}
      </span>
      <div class="ea-scroll">
        <table :aria-label="t('Normalized changes', '归一化改动')">
          <thead>
            <tr>
              <th>{{ t('Parameter', '参数') }}</th>
              <th>{{ t('Current', '当前值') }}</th>
              <th>{{ t('Proposed', '候选值') }}</th>
              <th>{{ t('First affected step', '最早受影响步骤') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="change in preview.changes" :key="change.key">
              <th scope="row" class="qt-wrap">
                <code>{{ change.key }}</code>
              </th>
              <td class="qt-wrap">
                <code>{{ value(change.before) }}</code>
              </td>
              <td class="qt-wrap">
                <code>{{ value(change.after) }}</code>
              </td>
              <td>
                {{
                  !change.changed
                    ? term('unchanged')
                    : catalog.get(change.key)?.outputOnly
                      ? t('Output only', '仅影响输出')
                      : (change.firstAffected ?? '—')
                }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div>
        {{ t('First affected step', '最早受影响步骤') }} ·
        <strong>{{ preview.firstAffected ?? '—' }}</strong>
        <button
          v-if="preview.firstAffected"
          type="button"
          class="ea-link"
          @click="emit('resource', preview.firstAffected)"
        >
          {{ t('Inspect step estimates', '查看该步资源预估') }}
        </button>
      </div>
      <details
        v-for="[label, steps] in [
          [t('Affected steps', '受影响步骤'), preview.affected],
          [
            t('Completed steps to recheck', '需重新验证的已完成步骤'),
            preview.invalidated,
          ],
          [t('Retained steps', '可保留的已完成步骤'), preview.retained],
        ] as const"
        :key="label"
      >
        <summary>{{ label }} · {{ steps.length }}</summary>
        <div v-if="steps.length" class="ea-row">
          <button
            v-for="step in steps"
            :key="step"
            class="ea-link"
            type="button"
            :title="t('Inspect step estimates', '查看该步资源预估')"
            @click="emit('resource', step)"
          >
            {{ step }}
          </button>
        </div>
        <span v-else>—</span>
      </details>
      <PreviewCost
        v-if="preview.affected.length"
        :preview="preview"
        :locale="locale"
        @resource="emit('resource', $event)"
      />
    </section>
  </div>
</template>
