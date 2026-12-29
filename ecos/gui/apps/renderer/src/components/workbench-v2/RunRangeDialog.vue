<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import Dialog from 'primevue/dialog'
import { computed, ref, watch } from 'vue'
import type { JourneyStep } from './workspaceJourney'
import { useWorkbenchI18n } from './workbenchV2I18n'
const props = defineProps<{
  visible: boolean
  steps: readonly JourneyStep[]
  initial?: string
}>()
const emit = defineEmits<{ close: []; run: [from: string, to: string] }>()
const { w } = useWorkbenchI18n()
const from = ref('')
const to = ref('')
const index = computed(() => props.steps.findIndex(({ id }) => id === from.value))
const end = computed(() => props.steps.findIndex(({ id }) => id === to.value))
watch(
  () => props.visible,
  (visible) => {
    if (!visible) return
    from.value =
      props.steps.find(({ id }) => id === props.initial)?.id ?? props.steps[0]?.id ?? ''
    to.value = props.steps[props.steps.length - 1]?.id ?? ''
  },
)
watch(index, (value) => {
  if (end.value < value) to.value = from.value
})
</script>

<template>
  <Dialog
    :visible="visible"
    modal
    :draggable="false"
    :header="w('range')"
    class="wb-dialog surface-popover"
    @update:visible="emit('close')"
  >
    <div class="wb-stack">
      <label class="wb-row"
        >{{ w('from') }}
        <select v-model="from" class="wb-input">
          <option v-for="step in steps" :key="step.id" :value="step.id">
            {{ stepTitleFor(step.label ?? step.id) }}
          </option>
        </select></label
      >
      <label class="wb-row"
        >{{ w('to') }}
        <select v-model="to" class="wb-input">
          <option
            v-for="(step, i) in steps"
            :key="step.id"
            :value="step.id"
            :disabled="i < index"
          >
            {{ stepTitleFor(step.label ?? step.id) }}
          </option>
        </select></label
      >
      <div class="wb-row">
        <button class="wb-button" @click="emit('close')">{{ w('cancel') }}</button>
        <button
          class="wb-button wb-primary"
          :disabled="index < 0 || end < index"
          @click="emit('run', from, to)"
        >
          {{ w('range') }}
        </button>
      </div>
    </div>
  </Dialog>
</template>
