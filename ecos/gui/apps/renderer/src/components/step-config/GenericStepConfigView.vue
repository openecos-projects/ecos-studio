<script setup lang="ts">
import StepConfigValueBlock from './StepConfigValueBlock.vue'

import type { StepParameterMeta } from './stepConfigMetadata'

const draft = defineModel<unknown>({ required: true })

withDefaults(
  defineProps<{
    siteWidthDbu?: number | null
    readonly?: boolean
    parameterDescriptions?: Record<string, string>
    parameterTypes?: Record<string, string>
    parameterMeta?: Record<string, StepParameterMeta>
    knobToParamIndex?: Record<string, string>
    visibleKeys?: ReadonlySet<string> | null
    highlightedKey?: string | null
  }>(),
  { readonly: false },
)
const emit = defineEmits<{ navigateKnob: [knobId: string] }>()
</script>

<template>
  <div
    class="sc-pro sc-cards max-w-full min-w-0"
    :class="{ 'is-readonly': readonly }"
    data-accent="indigo"
  >
    <StepConfigValueBlock
      v-model="draft"
      :depth="0"
      :max-depth="6"
      :readonly="readonly"
      :site-width-dbu="siteWidthDbu"
      :parameter-descriptions="parameterDescriptions"
      :parameter-types="parameterTypes"
      :parameter-meta="parameterMeta"
      :knob-to-param-index="knobToParamIndex"
      :visible-keys="visibleKeys"
      :highlighted-key="highlightedKey"
      @navigate-knob="emit('navigateKnob', $event)"
    />
  </div>
</template>
