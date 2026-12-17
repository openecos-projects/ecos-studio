<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { eccCliFlowStepId } from '@ecos-studio/shared'
import { useI18n } from '@/i18n'
import { getDesktopApi } from '@/platform/desktop'

const props = defineProps<{
  step: string
  workspaceHandle?: string
  revision?: number
  busy?: boolean
}>()
const { t } = useI18n()
const step = computed(() => eccCliFlowStepId(props.step))
const summary = ref<{ count: number; tcl: string; revisions?: number[] } | null>(null)
const confirming = ref(false)
const previous = ref(false)
const pending = ref(false)
const error = ref('')
watch(
  [step, () => props.workspaceHandle, () => props.revision],
  async ([step, workspaceHandle], _, onCleanup) => {
    let current = true
    onCleanup(() => {
      current = false
    })
    confirming.value = false
    previous.value = false
    summary.value = null
    error.value = ''
    if (!workspaceHandle || !['post_floorplan', 'routing', 'filler'].includes(step))
      return
    try {
      const result = await getDesktopApi().workspace.readLayoutEditSummary({
        workspaceHandle,
        step,
      })
      if (current) summary.value = result
    } catch (cause) {
      if (current) error.value = cause instanceof Error ? cause.message : String(cause)
    }
  },
  { immediate: true },
)
function confirmRestore(lastSave: boolean) {
  previous.value = lastSave
  confirming.value = true
}

async function reset() {
  const { workspaceHandle, revision } = props
  if (
    !workspaceHandle ||
    revision === undefined ||
    props.busy ||
    pending.value ||
    !confirming.value
  )
    return
  const activeStep = step.value
  const isCurrent = () =>
    props.workspaceHandle === workspaceHandle &&
    props.revision === revision &&
    step.value === activeStep
  pending.value = true
  confirming.value = false
  error.value = ''
  try {
    await getDesktopApi().workspace.resetLayoutEdits({
      workspaceHandle,
      expectedWorkspaceRevision: revision,
      step: activeStep,
      commandId: crypto.randomUUID(),
      ...(previous.value ? { previous: true } : {}),
    })
    if (isCurrent()) summary.value = null
  } catch (cause) {
    if (isCurrent()) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    pending.value = false
  }
}
</script>

<template>
  <section v-if="summary || error" class="wb-stack wb-divider">
    <template v-if="summary">
      <div class="wb-row">
        <span class="wb-pill">{{
          t('manualLayoutEditCount', { count: summary.count })
        }}</span>
        <button
          v-if="!confirming"
          type="button"
          class="wb-button"
          :disabled="busy || pending || revision === undefined"
          @click="confirmRestore(false)"
        >
          {{ t('manualLayoutReset') }}
        </button>
        <button
          v-if="summary.revisions && !confirming"
          type="button"
          class="wb-button"
          :disabled="busy || pending || revision === undefined"
          @click="confirmRestore(true)"
        >
          {{ t('manualLayoutUndo') }}
        </button>
      </div>
      <p v-if="summary.revisions" role="status">
        {{ t('manualLayoutStale', { versions: summary.revisions.join(', ') }) }}
      </p>
      <div v-if="confirming" class="wb-stack">
        <p>{{ t(previous ? 'manualLayoutUndoPrompt' : 'manualLayoutResetPrompt') }}</p>
        <div class="wb-row">
          <button
            type="button"
            class="wb-button"
            :disabled="busy || pending"
            @click="reset"
          >
            {{ t(previous ? 'manualLayoutUndo' : 'manualLayoutReset') }}
          </button>
          <button type="button" class="wb-button" @click="confirming = false">
            {{ t('cancel') }}
          </button>
        </div>
      </div>
      <details v-if="summary.tcl">
        <summary>edit_{{ step }}.tcl</summary>
        <pre class="overflow-auto">{{ summary.tcl }}</pre>
      </details>
    </template>
    <p v-if="error" role="alert">{{ error }}</p>
  </section>
</template>
