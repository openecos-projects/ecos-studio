<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { computed, ref, watch } from 'vue'
import type { EccQorSnapshotPrescription } from '@ecos-studio/shared'
import { activePlanStep, isUnsupportedTuningKey } from '@ecos/ai-core'
import { copyText } from '../workbenchExport'
import { useAnalysisI18n } from './analysisI18n'

const props = defineProps<{ item: EccQorSnapshotPrescription }>()
const emit = defineEmits<{ open: [step: string] }>()
const { t } = useAnalysisI18n()
const dialog = ref<HTMLDialogElement>()
const copied = ref<boolean>()
watch(
  () => props.item,
  () => dialog.value?.close(),
)

function owner(key: string) {
  const step = key.split(/[.:]/)[0]
  if (step === 'place') return 'placement'
  if (step === 'timing_opt') return 'routing'
  if (step === 'floorplan') return 'preFloorplan'
  return step
}
const entries = computed(() =>
  Object.entries(props.item.paramPatch).map(([key, value]) => ({
    key,
    setting: key + '=' + (Array.isArray(value) ? JSON.stringify(value) : String(value)),
    step: owner(key),
    supported: !isUnsupportedTuningKey(key),
  })),
)
// ECC resumes only after a fork and a separate param apply. Quote workspace
// data as literal POSIX shell arguments, including embedded single quotes.
function quote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'"
}
const command = computed(() => {
  const from = props.item.rerunFromStep
  if (!from || entries.value.some((entry) => !entry.supported)) return ''
  const target = '--project "$PROJECT" --workspace "$CANDIDATE"'
  const settings = entries.value.map((entry) => '--set ' + quote(entry.setting)).join(' ')
  return (
    'ecc workspace fork "${WORKSPACE:?}" "${CANDIDATE:?}" --project "${PROJECT:?}" --from ' +
    quote(activePlanStep(from)) +
    ' && ecc param apply ' +
    target +
    ' ' +
    settings +
    ' && ecc run ' +
    target +
    ' --resume'
  )
})
function showPreview() {
  copied.value = undefined
  dialog.value?.showModal()
}
function openStep(step: string) {
  dialog.value?.close()
  emit('open', step)
}
async function copyCommand() {
  copied.value = await copyText(command.value)
}
</script>
<template>
  <button class="ea-btn" type="button" @click="showPreview">
    {{ t('params') }}
  </button>
  <dialog ref="dialog" :aria-label="t('patchPreview')">
    <section class="ea-card">
      <header class="ea-toolbar">
        <h3>{{ t('patchPreview') }} · {{ item.title }}</h3>
        <button class="ea-btn" type="button" @click="dialog?.close()">
          {{ t('closePreview') }}
        </button>
      </header>
      <strong
        >{{ t('rerunFrom') }} ·
        {{
          stepTitleFor(item.rerunFromStep ? activePlanStep(item.rerunFromStep) : '—')
        }}</strong
      >
      <div v-for="entry in entries" :key="entry.key" class="ea-toolbar">
        <code>{{ entry.setting }}</code>
        <button
          v-if="entry.supported"
          type="button"
          class="ea-link"
          @click="openStep(entry.step)"
        >
          {{ stepTitleFor(entry.step) }} ↗
        </button>
      </div>
      <div v-if="item.guardrails.length" class="ea-note" data-tone="warn">
        {{ t('guardrails') }} · {{ item.guardrails.join(' · ') }}
      </div>
      <template v-if="command">
        <small>{{ t('cliVars') }}</small>
        <code>{{ command }}</code>
        <button class="ea-btn" type="button" @click="copyCommand">
          {{ copied == null ? t('copyCli') : t(copied ? 'copied' : 'copyFailed') }}
        </button>
      </template>
    </section>
  </dialog>
</template>
<style scoped>
dialog {
  width: min(640px, 90vw);
  padding: 0;
  color: inherit;
  background: var(--bg-secondary);
  border: 0;
  border-radius: 8px;
  overflow-wrap: anywhere;
}
dialog::backdrop {
  background: rgb(0 0 0 / 45%);
}
</style>
