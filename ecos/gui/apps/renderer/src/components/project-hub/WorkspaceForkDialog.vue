<script setup lang="ts">
import { computed, ref } from 'vue'
import Dialog from 'primevue/dialog'
import { useProjectHubI18n } from './projectHubI18n'
import { buildProjectHubCliPreview, type ForkOptions } from './workspaceCliActions'
import type { StepChoice } from './workspaceStepChoices'
const props = defineProps<{
  workspaceId: string
  steps: StepChoice[]
  occupiedIds: string[]
  disabled?: boolean
}>()
const emit = defineEmits<{ close: []; fork: [options: ForkOptions] }>()
const t = useProjectHubI18n()
const prefix = props.workspaceId + '_fork'
let suggested = prefix
for (let i = 2; props.occupiedIds.includes(suggested); i++) suggested = prefix + '_' + i
const target = ref(suggested)
const lastCompleted = props.steps.map((s) => s.completed).lastIndexOf(true)
const from = ref(
  (lastCompleted >= 0 && props.steps[lastCompleted + 1]?.id) ||
    props.steps.find((s) => s.id === 'pre_floorplan')?.id ||
    props.steps[0]?.id ||
    '',
)
const to = ref(props.steps[props.steps.length - 1]?.id ?? '')
const validId = computed(
  () =>
    /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(target.value) &&
    !props.occupiedIds.includes(target.value),
)
const options = computed(() => ({
  target: target.value,
  fromStep: from.value,
  ...(to.value ? { toStep: to.value } : {}),
}))
const valid = computed(() => {
  const ids = props.steps.map((s) => s.id)
  return (
    validId.value &&
    ids.includes(from.value) &&
    (!to.value || ids.indexOf(to.value) >= ids.indexOf(from.value))
  )
})
</script>
<template>
  <Dialog
    visible
    modal
    :header="t('forkWorkspace')"
    :style="{ width: 'min(32rem,94vw)' }"
    @update:visible="emit('close')"
  >
    <form
      class="hub-form hub-sweep-form"
      @submit.prevent="valid && !disabled && emit('fork', options)"
    >
      <label class="hub-span">
        <span>{{ t('newId') }}</span>
        <input v-model.trim="target" required
      /></label>
      <small v-if="!validId" role="alert">{{ t('invalidId') }}</small>
      <label>
        <span>{{ t('fromStep') }}</span>
        <select v-model="from">
          <option v-for="s in steps" :key="s.id" :value="s.id">{{ s.label }}</option>
        </select>
      </label>
      <label>
        <span>{{ t('toStep') }}</span>
        <select v-model="to">
          <option value="">—</option>
          <option v-for="s in steps" :key="s.id" :value="s.id">{{ s.label }}</option>
        </select>
      </label>
      <code class="hub-span">{{ buildProjectHubCliPreview(workspaceId, options) }}</code>
      <footer class="hub-row hub-span">
        <button type="button" @click="emit('close')">{{ t('cancel') }}</button>
        <button :disabled="disabled || !valid">{{ t('fork') }}</button>
      </footer>
    </form>
  </Dialog>
</template>
