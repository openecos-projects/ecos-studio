<script setup lang="ts">
import { onMounted } from 'vue'
import type { StepEnum } from '@/api/type'
import GenericStepConfigView from './GenericStepConfigView.vue'

import type { StepParameterMeta } from './stepConfigMetadata'

const draft = defineModel<unknown>({ required: true })

defineProps<{
  step: StepEnum
  siteWidthDbu?: number | null
  readonly?: boolean
  parameterDescriptions?: Record<string, string>
  parameterTypes?: Record<string, string>
  parameterMeta?: Record<string, StepParameterMeta>
  knobToParamIndex?: Record<string, string>
  visibleKeys?: ReadonlySet<string> | null
  highlightedKey?: string | null
}>()
const emit = defineEmits<{ initialized: []; navigateKnob: [knobId: string] }>()
let initialized = false

function emitInitialized(): void {
  if (initialized) return
  initialized = true
  emit('initialized')
}

onMounted(() => {
  emitInitialized()
})
</script>

<template>
  <component
    :is="GenericStepConfigView"
    v-model="draft"
    :readonly="readonly"
    :site-width-dbu="siteWidthDbu"
    :parameter-descriptions="parameterDescriptions"
    :parameter-types="parameterTypes"
    :parameter-meta="parameterMeta"
    :knob-to-param-index="knobToParamIndex"
    :visible-keys="visibleKeys"
    :highlighted-key="highlightedKey"
    @navigate-knob="emit('navigateKnob', $event)"
    @initialized="emitInitialized"
  />
</template>
