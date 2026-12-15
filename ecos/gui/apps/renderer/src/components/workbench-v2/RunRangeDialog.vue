<script setup lang="ts">
import Dialog from 'primevue/dialog'
import { computed, ref, watch } from 'vue'
import { eccDisabledRerunTargetReason } from '@ecos-studio/shared'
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
const targetDisabled = (id: string) => eccDisabledRerunTargetReason(id) !== null
const disabledSteps = computed(() =>
  props.steps.flatMap((step) => {
    const reason = eccDisabledRerunTargetReason(step.id)
    return reason ? [{ step, reason }] : []
  }),
)
watch(
  () => props.visible,
  (visible) => {
    if (!visible) return
    const selectable = props.steps.filter((step) => !targetDisabled(step.id))
    from.value =
      selectable.find(({ id }) => id === props.initial)?.id ?? selectable[0]?.id ?? ''
    to.value = selectable[selectable.length - 1]?.id ?? ''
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
          <option
            v-for="step in steps"
            :key="step.id"
            :value="step.id"
            :disabled="targetDisabled(step.id)"
            :title="eccDisabledRerunTargetReason(step.id) ?? undefined"
          >
            {{ step.label ?? step.id }}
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
            :disabled="i < index || targetDisabled(step.id)"
            :title="eccDisabledRerunTargetReason(step.id) ?? undefined"
          >
            {{ step.label ?? step.id }}
          </option>
        </select></label
      >
      <p v-for="entry in disabledSteps" :key="entry.step.id" class="wb-row" role="note">
        {{ entry.step.label ?? entry.step.id }}: {{ entry.reason }}
      </p>
      <div class="wb-row">
        <button class="wb-button" @click="emit('close')">{{ w('cancel') }}</button>
        <button
          class="wb-button wb-primary"
          :disabled="
            index < 0 || end < index || targetDisabled(from) || targetDisabled(to)
          "
          @click="emit('run', from, to)"
        >
          {{ w('range') }}
        </button>
      </div>
    </div>
  </Dialog>
</template>
