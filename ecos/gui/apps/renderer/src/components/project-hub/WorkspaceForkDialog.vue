<script setup lang="ts">
import { getOptionalDesktopApi } from '@/platform/desktop'
import type { EccWorkspaceCreateValidationResult } from '@ecos-studio/shared'
import { computed, ref, watch } from 'vue'
import Dialog from 'primevue/dialog'
import { useProjectHubI18n } from './projectHubI18n'
import { buildProjectHubCliPreview, type ForkOptions } from './workspaceCliActions'
import type { StepChoice } from './workspaceStepChoices'
const props = defineProps<{
  projectPath?: string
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
const idError = computed(() => {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(target.value)) return t('invalidId')
  return props.occupiedIds.includes(target.value) ? t('duplicateId') : ''
})
const options = computed(() => ({
  target: target.value,
  fromStep: from.value,
  ...(to.value ? { toStep: to.value } : {}),
}))
const validationError = computed(() => {
  if (idError.value) return idError.value
  const ids = props.steps.map((s) => s.id)
  if (!ids.length) return t('forkNoSteps')
  if (props.disabled) return t('forkLocked')
  if (
    !ids.includes(from.value) ||
    (to.value && ids.indexOf(to.value) < ids.indexOf(from.value))
  )
    return t('forkRange')
  return ''
})
const valid = computed(() => !validationError.value)
const preview = ref<EccWorkspaceCreateValidationResult>()
const checking = ref(false)
watch(
  [valid, options, () => props.projectPath, () => props.workspaceId],
  (_, __, cleanup) => {
    preview.value = undefined
    const projectRoot = props.projectPath
    checking.value = Boolean(projectRoot && valid.value)
    if (!projectRoot || !valid.value) return
    let current = true
    const deadline = setTimeout(() => {
      current = false
      checking.value = false
      preview.value = { availability: 'unavailable', issues: [] }
    }, 15000)
    const timer = setTimeout(async () => {
      try {
        const result = await getOptionalDesktopApi()?.workspaceCreationModel.validate({
          projectRoot,
          projectMode: 'select',
          targetDirectory: projectRoot + '/' + target.value,
          workspaceBindings: {},
          workspaceSpec: {
            flow: { fromStepId: from.value, throughStepId: to.value || undefined },
          },
          deriveFrom: { workspaceId: props.workspaceId },
        })
        if (current) preview.value = result
      } catch {
        if (current) preview.value = { availability: 'unavailable', issues: [] }
      } finally {
        clearTimeout(deadline)
        if (current) checking.value = false
      }
    }, 250)
    cleanup(() => {
      current = false
      clearTimeout(timer)
      clearTimeout(deadline)
    })
  },
  { immediate: true },
)
const isContinuationMode = computed(() => {
  const lastStep = props.steps[props.steps.length - 1]?.id ?? ''
  return !to.value || (to.value === 'harden' && lastStep === 'harden')
})
const canSubmit = computed(
  () =>
    valid.value &&
    !checking.value &&
    !preview.value?.issues.some((issue) => issue.severity === 'error'),
)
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
      @submit.prevent="canSubmit && !disabled && emit('fork', options)"
    >
      <label class="hub-span">
        <span>{{ t('newId') }}</span>
        <input v-model.trim="target" :aria-invalid="!!idError" required
      /></label>
      <small v-if="validationError" class="hub-span" role="alert">{{
        validationError
      }}</small>
      <small v-else-if="checking" class="hub-span" role="status">{{
        t('forkChecking')
      }}</small>
      <small
        v-else-if="preview?.availability === 'unavailable'"
        class="hub-span"
        role="status"
      >
        {{ t('forkUnchecked') }} {{ preview.reason }}
      </small>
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
      <small class="hub-span hub-muted">
        {{ t(isContinuationMode ? 'forkModeContinuation' : 'forkModeBounded') }}
      </small>
      <p
        v-for="(issue, i) in preview?.issues"
        :key="i"
        :role="issue.severity === 'error' ? 'alert' : 'status'"
        class="hub-span"
      >
        {{ issue.details.reason || issue.code }}
      </p>
      <footer class="hub-row hub-span">
        <button type="button" @click="emit('close')">{{ t('cancel') }}</button>
        <button :disabled="disabled || !canSubmit">{{ t('fork') }}</button>
      </footer>
    </form>
  </Dialog>
</template>
