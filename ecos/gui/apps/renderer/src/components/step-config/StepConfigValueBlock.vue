<script setup lang="ts">
import { computed } from 'vue'
import StepConfigValueBlock from './StepConfigValueBlock.vue'
import StepConfigSchemaField from './StepConfigSchemaField.vue'
import StepConfigParameterHeader from './StepConfigParameterHeader.vue'
import { useI18n } from '@/i18n'
import { resolveParameterKnowledge } from './parameterKnowledge'
import type { StepParameterMeta } from './stepConfigMetadata'
import { enumChoices, isNullable, pairControlSpec } from './stepConfigControlSpecs'

const model = defineModel<unknown>({ required: true })

const props = withDefaults(
  defineProps<{
    depth?: number
    maxDepth?: number
    readonly?: boolean
    parameterDescriptions?: Record<string, string>
    parameterTypes?: Record<string, string>
    parameterMeta?: Record<string, StepParameterMeta>
    knobToParamIndex?: Record<string, string>
    siteWidthDbu?: number | null
    visibleKeys?: ReadonlySet<string> | null
    highlightedKey?: string | null
    /** Parameter path used to resolve descriptions and numeric types. */
    path?: string
  }>(),
  { depth: 0, maxDepth: 5, readonly: false, path: '' },
)

const emit = defineEmits<{ navigateKnob: [knobId: string] }>()
const { t } = useI18n()
const meta = computed(() => props.parameterMeta?.[props.path])
const pendingUnset = computed(
  () =>
    model.value === null && isNullable(meta.value) && meta.value?.committedValue != null,
)
const knowledge = computed(() =>
  resolveParameterKnowledge(props.path, props.knobToParamIndex),
)
const schemaField = computed(() => {
  const value = model.value
  return (
    value === null ||
    typeof value !== 'object' ||
    !!enumChoices(meta.value) ||
    !!pairControlSpec(props.path, value, meta.value)
  )
})

function parameterType(path: string) {
  return props.parameterMeta?.[path]?.type ?? props.parameterTypes?.[path]
}

const childProps = computed(() => ({
  depth: props.depth + 1,
  maxDepth: props.maxDepth,
  readonly: props.readonly,
  parameterDescriptions: props.parameterDescriptions,
  parameterTypes: props.parameterTypes,
  parameterMeta: props.parameterMeta,
  knobToParamIndex: props.knobToParamIndex,
}))

function childPath(key: string): string {
  return props.path ? `${props.path}.${key}` : key
}

function itemPath(index: number): string {
  return `${props.path}[${index}]`
}

function cellPath(rowIndex: number, key: string): string {
  return `${itemPath(rowIndex)}.${key}`
}

function descriptionFor(path: string): string | undefined {
  const description = (
    props.parameterMeta?.[path]?.description ?? props.parameterDescriptions?.[path]
  )?.trim()
  return description || undefined
}

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

const uniformTable = computed(() => {
  const v = model.value
  if (!Array.isArray(v) || v.length === 0) return null
  const first = v[0]
  if (!isObj(first)) return null
  const keys = Object.keys(first)
  if (!keys.length) return null
  if (!v.every((row) => isObj(row) && keys.every((k) => k in row))) return null
  return { keys, rows: v as Record<string, unknown>[] }
})

const objectKeys = computed(() => {
  const v = model.value
  if (!isObj(v)) return []
  return Object.keys(v)
    .filter(
      (key) => props.depth !== 0 || !props.visibleKeys || props.visibleKeys.has(key),
    )
    .sort((a, b) => a.localeCompare(b))
})

function setKey(key: string, value: unknown) {
  if (!props.readonly && isObj(model.value))
    model.value = { ...model.value, [key]: value }
}

function setCell(index: number, key: string, value: unknown) {
  const row = uniformTable.value?.rows[index]
  if (row) setPrim(index, { ...row, [key]: value })
}

function removeAt(index: number) {
  if (!props.readonly && Array.isArray(model.value)) {
    model.value = model.value.filter((_, position) => position !== index)
  }
}

function append(value: unknown) {
  if (!props.readonly && Array.isArray(model.value)) model.value = [...model.value, value]
}

function setPrim(index: number, value: unknown) {
  if (!props.readonly && Array.isArray(model.value)) {
    model.value = model.value.map((item, position) => (position === index ? value : item))
  }
}
</script>

<template>
  <div class="sc-pro-value">
    <StepConfigSchemaField
      v-if="schemaField || depth >= maxDepth"
      :json="!schemaField"
      v-model="model"
      :path="path"
      :type="parameterType(path)"
      :parent-type="parameterType(path.replace(/\[\d+\].*$/, ''))"
      :meta="meta"
      :pending-unset="pendingUnset"
      :knowledge="knowledge"
      :readonly="readonly"
    />

    <!-- Uniform table -->
    <div v-else-if="uniformTable" class="sc-pro-table-wrap">
      <table class="sc-pro-table sc-pro-table--uniform">
        <thead>
          <tr>
            <th v-for="k in uniformTable.keys" :key="k">{{ k }}</th>
            <th v-if="!readonly" class="w-10"></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, ri) in uniformTable.rows" :key="ri">
            <td v-for="k in uniformTable.keys" :key="k" class="align-top">
              <StepConfigValueBlock
                v-bind="childProps"
                :model-value="row[k]"
                :path="cellPath(ri, k)"
                @update:model-value="setCell(ri, k, $event)"
              />
            </td>
            <td v-if="!readonly">
              <button
                type="button"
                class="sc-pro-btn sc-pro-btn--danger"
                :title="t('stepConfigRemoveRow')"
                @click="removeAt(ri)"
              >
                <i class="ri-delete-bin-line"></i>
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      <div
        v-if="!readonly"
        class="border-t border-(--border-color) bg-(--bg-secondary)/40 px-2 py-2"
      >
        <button
          type="button"
          class="sc-pro-btn"
          @click="append(Object.fromEntries(uniformTable.keys.map((key) => [key, ''])))"
        >
          <i class="ri-add-line"></i>
          {{ t('stepConfigAddRow') }}
        </button>
      </div>
    </div>

    <!-- List items -->
    <div v-else-if="Array.isArray(model)" class="min-w-0 space-y-1">
      <div
        v-for="(item, i) in model"
        :key="i"
        class="flex w-full min-w-0 items-center gap-2"
      >
        <StepConfigValueBlock
          v-bind="childProps"
          class="min-w-0 flex-1"
          :model-value="item"
          :path="itemPath(i)"
          @update:model-value="setPrim(i, $event)"
        />
        <button
          v-if="!readonly"
          type="button"
          class="sc-pro-btn sc-pro-btn--danger shrink-0"
          :title="t('stepConfigRemoveItem')"
          @click="removeAt(i)"
        >
          <i class="ri-close-line"></i>
        </button>
      </div>
      <button v-if="!readonly" type="button" class="sc-pro-btn" @click="append('')">
        <i class="ri-add-line"></i>
        {{ t('stepConfigAddItem') }}
      </button>
    </div>

    <!-- Object fields -->
    <div v-else class="space-y-2">
      <div
        v-for="k in objectKeys"
        :key="k"
        class="sc-pro-subpanel"
        :class="{ 'ring-1 ring-(--accent-color)': depth === 0 && k === highlightedKey }"
        :data-parameter-key="depth === 0 ? k : undefined"
      >
        <StepConfigParameterHeader
          v-if="depth === 0"
          :param="k"
          :value="(model as Record<string, unknown>)[k]"
          :meta="parameterMeta?.[k]"
          :knowledge="resolveParameterKnowledge(k, knobToParamIndex)"
          :site-width-dbu="siteWidthDbu"
          :readonly="readonly"
          @apply="setKey(k, $event)"
          @navigate-knob="emit('navigateKnob', $event)"
        />
        <div v-else class="sc-pro-subpanel__title">
          {{ k }}
        </div>
        <div v-if="descriptionFor(childPath(k))" class="sc-pro-subpanel__description">
          {{ descriptionFor(childPath(k)) }}
        </div>
        <StepConfigValueBlock
          v-bind="childProps"
          :model-value="(model as Record<string, unknown>)[k]"
          :path="childPath(k)"
          @update:model-value="setKey(k, $event)"
        />
      </div>
    </div>
  </div>
</template>
