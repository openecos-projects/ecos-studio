<script setup lang="ts">
import { computed } from 'vue'
import { stepTitleFor } from '@/i18n/steps'
import { useI18n } from '@/i18n'
import ParameterKnowledgeCard from './ParameterKnowledgeCard.vue'
import type {
  KnowledgeValue,
  ParameterKnowledgeCard as Knowledge,
} from './parameterKnowledge'
import {
  cloneParameterValue,
  formatParameterTitle,
  isModifiedFromDefault,
  type StepParameterMeta,
} from './stepConfigMetadata'

const props = defineProps<{
  param: string
  value: unknown
  meta?: StepParameterMeta
  knowledge?: Knowledge
  siteWidthDbu?: number | null
  readonly?: boolean
}>()
const emit = defineEmits<{ apply: [value: unknown]; navigateKnob: [knobId: string] }>()
const { t } = useI18n()
const modified = computed(() => isModifiedFromDefault(props.value, props.meta))
const restriction = computed(() => {
  switch (props.meta?.tuningRestriction) {
    case 'unsupported':
      return t('stepConfigNativeUnsupported')
    case 'not_consumed':
      return t('stepConfigNotConsumed')
    case 'manual':
      return t('stepConfigManualOnly')
    default:
      return undefined
  }
})

function applyReference(value: KnowledgeValue) {
  // The placement boolean flag is stored as an int in older catalogs.
  const numericFlag =
    typeof value === 'boolean' &&
    (props.meta?.type === 'int' || typeof props.value === 'number')
  emit('apply', numericFlag ? Number(value) : value)
}
</script>

<template>
  <div class="flex flex-wrap items-center gap-2">
    <div class="min-w-0 flex-1">
      <div class="sc-pro-subpanel__title mb-0! tracking-normal! normal-case!">
        {{ formatParameterTitle(param, t) }}
      </div>
      <div class="font-mono text-[10px] break-all text-(--text-secondary)">
        {{ param }}
      </div>
      <div v-if="meta?.firstAffected" class="text-[11px] text-(--text-secondary)">
        {{ t('stepConfigFirstAffected') }} · {{ stepTitleFor(meta.firstAffected) }}
      </div>
      <div v-if="restriction" class="text-[11px] text-(--warning-color)">
        {{ restriction }}
      </div>
    </div>
    <span
      v-if="meta?.unit"
      class="rounded-full border border-(--border-color) px-2 py-0.5 text-[10px] text-(--text-secondary)"
    >
      {{ meta.unit }}
    </span>
    <span
      v-if="modified"
      class="min-w-0 text-[10px] font-semibold break-all text-(--warning-color)"
      >{{ t('stepConfigModified') }} · {{ JSON.stringify(meta?.defaultValue) }} →
      {{ JSON.stringify(value) }}</span
    >
    <button
      v-if="modified && meta?.defaultValue !== null"
      type="button"
      class="sc-pro-btn"
      :disabled="readonly"
      :title="
        t('stepConfigResetDefaultValue', {
          value: JSON.stringify(meta?.defaultValue) ?? '',
        })
      "
      @click="emit('apply', cloneParameterValue(meta?.defaultValue))"
    >
      {{ t('stepConfigResetDefault') }}
    </button>
    <ParameterKnowledgeCard
      v-if="knowledge"
      :card="knowledge"
      :readonly="readonly || Boolean(restriction)"
      :site-width-dbu="siteWidthDbu"
      @apply-value="applyReference"
      @navigate-knob="emit('navigateKnob', $event)"
    />
  </div>
</template>
