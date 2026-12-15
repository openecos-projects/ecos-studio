<script setup lang="ts">
import { ref, onBeforeUnmount, watch } from 'vue'
import { copyText } from '../workbenchExport'
import { useAnalysisI18n } from './analysisI18n'
const props = defineProps<{ text: string }>()
const { t } = useAnalysisI18n()
const feedback = ref<'copied' | 'copyFailed' | null>(null)
let timer: ReturnType<typeof setTimeout> | undefined
let attempt = 0
function reset() {
  attempt++
  clearTimeout(timer)
  feedback.value = null
}
watch(() => props.text, reset)
onBeforeUnmount(reset)
async function copy() {
  reset()
  const id = attempt
  const ok = await copyText(props.text)
  if (id !== attempt) return
  feedback.value = ok ? 'copied' : 'copyFailed'
  timer = setTimeout(reset, 1600)
}
</script>
<template>
  <span class="ea-copy" :title="text"
    ><span>{{ text || '—' }}</span>
    <button
      v-if="text"
      class="ea-link"
      type="button"
      :aria-label="t('copy') + ' ' + text"
      @click.stop="copy"
    >
      <i class="ri-file-copy-line" aria-hidden="true" /><span aria-live="polite">{{
        feedback ? t(feedback) : ''
      }}</span>
    </button></span
  >
</template>
