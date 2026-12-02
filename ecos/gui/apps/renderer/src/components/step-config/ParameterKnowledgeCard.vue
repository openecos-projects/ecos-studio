<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { useI18n } from '@/i18n'
import {
  convertKnowledgeReferenceValue,
  type KnowledgeValue,
  type ParameterKnowledgeCard,
} from './parameterKnowledge'
import { useParameterKnowledgeCopy } from './parameterKnowledgeCopy'
import { formatNumericBounds, numericBounds } from './stepConfigControlSpecs'

const props = defineProps<{
  card: ParameterKnowledgeCard
  readonly?: boolean
  siteWidthDbu?: number | null
}>()
const emit = defineEmits<{
  applyValue: [value: KnowledgeValue]
  navigateKnob: [knobId: string]
}>()
const { t } = useI18n()
const copy = useParameterKnowledgeCopy()
const content = computed(() => copy(props.card))
const expanded = ref(false)
const id = useId()
const references = computed(() =>
  props.card.domain.referenceValues.map((value) =>
    convertKnowledgeReferenceValue(props.card, value, props.siteWidthDbu),
  ),
)
const needsSiteWidth = computed(
  () =>
    props.card.writeMapping.kind === 'site_to_dbu' &&
    references.value.some(({ applicable }) => !applicable),
)
const bounds = computed(() => numericBounds(undefined, props.card))
</script>

<template>
  <button
    type="button"
    class="sc-pro-btn rounded-full"
    :aria-label="t('stepConfigKnowledge', { param: card.knobId })"
    :aria-expanded="expanded"
    :aria-controls="id"
    @click="expanded = !expanded"
  >
    ?
  </button>
  <section
    v-if="expanded"
    :id="id"
    class="mt-2 basis-full space-y-2 rounded-md border border-(--border-color) bg-(--bg-secondary) p-3 text-[11px] text-(--text-primary)"
  >
    <div class="flex flex-wrap items-center gap-2">
      <span class="rounded-full border border-(--border-color) px-2 py-0.5">{{
        t('stepConfigAudited')
      }}</span>
      <strong>{{ card.toolName }}</strong>
    </div>
    <div>
      <strong>{{ t('stepConfigDomain') }}</strong>
      <span class="ml-2 font-mono"
        >{{ bounds ? formatNumericBounds(bounds) : '' }} {{ content.unit }}</span
      >
      <div class="mt-1 flex flex-wrap gap-1">
        <button
          v-for="reference in references"
          :key="reference.displayLabel"
          type="button"
          class="sc-pro-btn"
          :disabled="readonly || !reference.applicable"
          @click="reference.applicable && emit('applyValue', reference.value)"
        >
          {{
            typeof reference.value === 'boolean'
              ? t(reference.value ? 'stepConfigTrue' : 'stepConfigFalse')
              : reference.displayLabel
          }}
        </button>
      </div>
      <p v-if="needsSiteWidth" class="mt-1">{{ t('stepConfigReferenceSiteWidth') }}</p>
    </div>
    <div>
      <strong>{{ t('stepConfigMechanism') }}</strong>
      <p class="mt-0.5">{{ content.mechanism }}</p>
    </div>
    <div v-if="content.conditions.length">
      <strong>{{ t('stepConfigConditions') }}</strong>
      <ul class="mt-0.5 list-inside list-disc">
        <li v-for="condition in content.conditions" :key="condition">{{ condition }}</li>
      </ul>
    </div>
    <div v-if="card.interactions.length">
      <strong>{{ t('stepConfigInteractions') }}</strong>
      <div class="mt-1 flex flex-wrap gap-1">
        <button
          v-for="interaction in card.interactions"
          :key="interaction.knobId"
          type="button"
          class="sc-pro-btn font-mono"
          @click="emit('navigateKnob', interaction.knobId)"
        >
          {{ interaction.knobId }}
        </button>
      </div>
    </div>
  </section>
</template>
