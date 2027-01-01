<script setup lang="ts">
import { formatFrequencyMhz } from '@/utils/formatFrequencyMhz'
import { computed, ref, watch } from 'vue'
import Textarea from 'primevue/textarea'
import InputText from 'primevue/inputtext'
import InputNumber from 'primevue/inputnumber'
import Checkbox from 'primevue/checkbox'
import { useI18n } from '@/i18n'
import type { ParameterKnowledgeCard } from './parameterKnowledge'
import { formatParameterTitle, type StepParameterMeta } from './stepConfigMetadata'
import {
  enumChoices,
  initialValueForNullableType,
  isNullable,
  nullableClearAction,
  numericBounds,
  pairControlSpec,
  violatedNumericRange,
} from './stepConfigControlSpecs'

const model = defineModel<unknown>({ required: true })
const props = defineProps<{
  path: string
  json?: boolean
  type?: string
  parentType?: string
  readonly?: boolean
  pendingUnset?: boolean
  meta?: StepParameterMeta
  knowledge?: ParameterKnowledgeCard
}>()
const { t } = useI18n()
const title = computed(() => formatParameterTitle(props.path, t))
const meta = computed(() => props.meta)

const pair = computed(() => pairControlSpec(props.path, model.value, meta.value))
const clearAction = computed(() => nullableClearAction(model.value, meta.value))
const inheritedSource = computed(() => {
  if (
    !meta.value?.hasDefault ||
    meta.value.defaultValue !== null ||
    meta.value.committedValue == null
  )
    return undefined
  if (meta.value.source === 'project') return 'stepConfigInheritedProject'
  if (meta.value.source === 'pdk') return 'stepConfigInheritedPdk'
  if (meta.value.source === 'base') return 'stepConfigInheritedValue'
  return undefined
})
const choices = computed(() =>
  enumChoices(meta.value)?.filter((choice) => choice !== null),
)
const options = computed(() => {
  const values: unknown[] = choices.value ? [...choices.value] : []
  if (!values.includes(model.value)) values.unshift(model.value)
  return values
})
const nullableInitial = computed(() => {
  const value = initialValueForNullableType(meta.value)
  if (!choices.value || choices.value.some((choice) => choice === value)) return value
  return choices.value[0] ?? value
})
const rangeWarning = computed(() =>
  violatedNumericRange(
    model.value,
    numericBounds(
      meta.value,
      props.knowledge?.writeMapping.kind === 'identity' ? props.knowledge : undefined,
    ),
  ),
)

function optionLabel(value: unknown) {
  if (typeof value === 'boolean') return t(value ? 'stepConfigTrue' : 'stepConfigFalse')
  return typeof value === 'string' ? value : formatFallback(value)
}

function choose(event: Event) {
  const index = (event.target as HTMLSelectElement).selectedIndex
  if (index >= 0) setScalar(options.value[index])
}

function numberType(path: string): string | undefined {
  const type = path === props.path ? (props.type ?? props.meta?.type) : undefined
  if (type) {
    return type.toLowerCase().match(/\b(?:int|float)\b/)?.[0]
  }
  const listType = props.parentType ?? props.meta?.type ?? props.type
  const itemTypes = listType
    ?.toLowerCase()
    .match(/(?:list|tuple|pair)\[([^\]]+)\]/)?.[1]
    ?.split(',')
  const itemIndex = Number(path.match(/\[(\d+)\]/)?.[1] ?? 0)
  return itemTypes?.[itemTypes.length === 1 ? 0 : itemIndex]?.trim()
}

function numberFractionDigits(path: string, value: number): number {
  const type = numberType(path)
  if (type === 'int' || (type !== 'float' && Number.isInteger(value))) return 0

  const text = String(value).toLowerCase()
  const [coefficient, exponentText] = text.split('e')
  const decimalPlaces = coefficient.split('.')[1]?.length ?? 0
  const exponent = exponentText ? Number(exponentText) : 0
  return Math.max(2, decimalPlaces - exponent)
}

function numberStep(path: string, value: number): number {
  return 10 ** -numberFractionDigits(path, value)
}

function itemPath(index: number): string {
  return `${props.path}[${index}]`
}

function setScalar(value: unknown) {
  if (!props.readonly && (value !== null || !meta.value || clearAction.value))
    model.value = value
}

const frequencyDraft = ref<string>()
function stageFrequency(value: string | undefined) {
  frequencyDraft.value = value
  if (value && Number.isFinite(Number(value))) setScalar(Number(value))
}

function restoreFrequency(event: FocusEvent) {
  const field = event.target as HTMLInputElement
  frequencyDraft.value = undefined
  if (typeof model.value === 'number') field.value = formatFrequencyMhz(model.value)
}

function setPrim(index: number, value: number) {
  if (!Array.isArray(model.value)) return
  setScalar(model.value.map((item, position) => (position === index ? value : item)))
}

function formatFallback(v: unknown): string {
  try {
    return JSON.stringify(v, null, 2)
  } catch {
    return String(v)
  }
}

const jsonInvalid = ref(false)
const jsonEdit = ref<string>()

watch(
  [() => model.value, () => props.json],
  ([value, json]) => {
    if (frequencyDraft.value !== undefined && Number(frequencyDraft.value) !== value)
      frequencyDraft.value = undefined
    jsonInvalid.value = false
    if (json) jsonEdit.value = formatFallback(value)
  },
  { deep: true, immediate: true },
)

function applyJsonEdit(): void {
  if (props.readonly) return
  try {
    jsonInvalid.value = false
    setScalar(JSON.parse(jsonEdit.value ?? ''))
  } catch {
    jsonInvalid.value = true
  }
}
</script>

<template>
  <div class="w-full min-w-0">
    <!-- Max depth exceeded: JSON -->
    <div v-if="json" class="field">
      <label>JSON</label>
      <Textarea
        v-model="jsonEdit"
        auto-resize
        rows="6"
        fluid
        class="w-full min-w-0 font-mono text-[11px]"
        :readonly="readonly"
        @blur="applyJsonEdit"
        :aria-invalid="jsonInvalid"
      />
      <small v-if="jsonInvalid" role="alert" class="text-(--danger-color)">{{
        t('invalidParameterJson')
      }}</small>
    </div>

    <select
      v-else-if="choices && model !== null"
      class="sc-pro-select w-full rounded border border-(--border-color) bg-(--bg-primary) px-2 py-1.5 text-[11px] text-(--text-primary)"
      :aria-label="title || undefined"
      :value="options.indexOf(model)"
      :disabled="readonly"
      @change="choose"
    >
      <option v-for="(option, index) in options" :key="index" :value="index">
        {{ optionLabel(option) }}
      </option>
    </select>

    <div v-else-if="pair && !pair.malformed" class="grid grid-cols-2 gap-2">
      <label
        v-for="(label, index) in pair.labels"
        :key="label"
        class="min-w-0 text-[11px] text-(--text-secondary)"
      >
        {{ t(label) }} <span v-if="pair.unit">({{ pair.unit }})</span>
        <InputNumber
          :model-value="(model as number[])[index]"
          size="small"
          fluid
          :readonly="readonly"
          :max-fraction-digits="
            numberFractionDigits(itemPath(index), (model as number[])[index]!)
          "
          :use-grouping="false"
          :step="numberStep(itemPath(index), (model as number[])[index]!)"
          @update:model-value="setPrim(index, $event ?? 0)"
        />
      </label>
    </div>

    <div v-else-if="pair">
      <pre class="font-mono whitespace-pre-wrap">{{ formatFallback(model) }}</pre>
      <button
        v-if="!readonly"
        type="button"
        class="sc-pro-btn"
        @click="setScalar(pair.repairedValue)"
      >
        {{ t('stepConfigRepairPair') }}
      </button>
    </div>
    <!-- Scalar -->
    <div v-else class="sc-field w-full min-w-0">
      <InputText
        v-if="typeof model === 'string'"
        :aria-label="title || undefined"
        :readonly="readonly"
        :model-value="model"
        size="small"
        fluid
        class="w-full min-w-0"
        @update:model-value="setScalar($event)"
      />
      <!-- Stage MHz edits on input, including fractional changes to integral values. -->
      <InputText
        v-else-if="path === 'design.frequency_mhz' && typeof model === 'number'"
        type="number"
        step="any"
        :aria-label="title"
        :readonly="readonly"
        :model-value="frequencyDraft ?? formatFrequencyMhz(model)"
        @focus="frequencyDraft = String(model)"
        size="small"
        fluid
        class="w-full min-w-0"
        @update:model-value="stageFrequency"
        @blur="restoreFrequency"
      />
      <InputNumber
        v-else-if="typeof model === 'number'"
        :aria-label="title || undefined"
        :readonly="readonly"
        :model-value="model"
        size="small"
        fluid
        class="w-full min-w-0"
        :max-fraction-digits="numberFractionDigits(path, model as number)"
        :use-grouping="false"
        :step="numberStep(path, model as number)"
        @update:model-value="setScalar($event ?? 0)"
      />
      <div v-else-if="typeof model === 'boolean'" class="flex items-center gap-2">
        <Checkbox
          :model-value="model"
          :disabled="readonly"
          :aria-label="title || undefined"
          binary
          @update:model-value="setScalar($event)"
        />
        <span class="text-[11px] text-(--text-secondary)">{{
          t(model ? 'stepConfigTrue' : 'stepConfigFalse')
        }}</span>
      </div>
      <div v-else class="flex flex-wrap items-center gap-2">
        <span
          class="rounded-full border border-(--border-color) px-2 py-0.5 text-[11px] text-(--text-secondary)"
          >{{ t(pendingUnset ? 'stepConfigRemoveOverride' : 'stepConfigUnset') }}</span
        >
        <button
          v-if="!readonly && model === null && isNullable(meta)"
          type="button"
          class="sc-pro-btn"
          @click="setScalar(nullableInitial)"
        >
          {{ t('stepConfigSetValue') }}
        </button>
      </div>
    </div>

    <p v-if="rangeWarning" role="status" class="mt-1 text-[11px] text-(--warning-color)">
      {{ t('stepConfigOutOfRange', { range: rangeWarning }) }}
    </p>
    <button
      v-if="!readonly && clearAction"
      type="button"
      class="sc-pro-btn mt-1"
      @click="setScalar(null)"
    >
      {{ t(clearAction) }}
    </button>
    <span
      v-else-if="inheritedSource"
      class="mt-1 inline-block text-[11px] text-(--text-secondary)"
    >
      {{ t(inheritedSource) }}
    </span>
  </div>
</template>
