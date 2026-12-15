<script setup lang="ts">
import { computed, ref } from 'vue'
import Dialog from 'primevue/dialog'
import { useProjectHubI18n } from './projectHubI18n'
import { buildProjectHubCliPreview, type RunOptions } from './workspaceCliActions'
import type { StepChoice } from './workspaceStepChoices'
const props = defineProps<{
  workspaceId: string
  steps: StepChoice[]
  disabled?: boolean
}>()
const emit = defineEmits<{ close: []; run: [options: RunOptions] }>()
const t = useProjectHubI18n()
const mode = ref('range')
const from = ref('')
const to = ref('')
const step = ref(props.steps.find((s) => !s.disabled)?.id ?? '')
const force = ref(false)
const disabledSteps = computed(() =>
  props.steps.filter((s) => s.disabled && s.disabledReason),
)
const options = computed<RunOptions>(() => {
  if (mode.value === 'single') return { step: step.value, force: force.value }
  return {
    ...(from.value && { fromStep: from.value }),
    ...(to.value && { toStep: to.value }),
    ...(!from.value && to.value && { resume: true }),
  }
})
const valid = computed(() => {
  const ids = props.steps.map((s) => s.id)
  const selectable = new Set(props.steps.filter((s) => !s.disabled).map((s) => s.id))
  if (mode.value === 'single') return selectable.has(step.value)
  return (
    Boolean(from.value || to.value) &&
    (!from.value || selectable.has(from.value)) &&
    (!to.value || selectable.has(to.value)) &&
    (!from.value || !to.value || ids.indexOf(from.value) <= ids.indexOf(to.value))
  )
})
</script>
<template>
  <Dialog
    visible
    modal
    :header="t('runRange')"
    :style="{ width: 'min(32rem,94vw)' }"
    @update:visible="emit('close')"
  >
    <form
      class="hub-form hub-sweep-form"
      @submit.prevent="valid && !disabled && emit('run', options)"
    >
      <label class="hub-span">
        <span>{{ t('runMode') }}</span>
        <select v-model="mode">
          <option value="range">{{ t('rangeMode') }}</option>
          <option value="single">{{ t('singleMode') }}</option>
        </select>
      </label>
      <template v-if="mode === 'range'">
        <label>
          <span>{{ t('fromStep') }}</span>
          <select v-model="from">
            <option value="">—</option>
            <option
              v-for="s in steps"
              :key="s.id"
              :value="s.id"
              :disabled="s.disabled"
              :title="s.disabledReason"
            >
              {{ s.label }}
            </option>
          </select>
        </label>
        <label>
          <span>{{ t('toStep') }}</span>
          <select v-model="to">
            <option value="">—</option>
            <option
              v-for="s in steps"
              :key="s.id"
              :value="s.id"
              :disabled="s.disabled"
              :title="s.disabledReason"
            >
              {{ s.label }}
            </option>
          </select>
        </label>
      </template>
      <template v-else>
        <label>
          <span>{{ t('onlyStep') }}</span>
          <select v-model="step">
            <option
              v-for="s in steps"
              :key="s.id"
              :value="s.id"
              :disabled="s.disabled"
              :title="s.disabledReason"
            >
              {{ s.label }}
            </option>
          </select>
        </label>
        <label><input type="checkbox" v-model="force" />{{ t('forceRerun') }}</label>
      </template>
      <p v-for="s in disabledSteps" :key="s.id" class="hub-span hub-muted" role="note">
        {{ s.label }}: {{ s.disabledReason }}
      </p>
      <code class="hub-span">{{ buildProjectHubCliPreview(workspaceId, options) }}</code>
      <footer class="hub-row hub-span">
        <button type="button" @click="emit('close')">{{ t('cancel') }}</button>
        <button :disabled="disabled || !valid">{{ t('runFlow') }}</button>
      </footer>
    </form>
  </Dialog>
</template>
