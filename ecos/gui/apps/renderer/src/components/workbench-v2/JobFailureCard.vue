<script setup lang="ts">
import { ref, watch } from 'vue'
import {
  formatDiagnosisReport,
  type FailureDiagnosis,
  type FailureAction,
} from './failureDiagnosis'
import { copyText } from './workbenchExport'
import { useWorkbenchI18n } from './workbenchV2I18n'

const props = defineProps<{ diagnosis: FailureDiagnosis }>()
const emit = defineEmits<{
  fix: [action: FailureAction]
  'open-source': [location: NonNullable<FailureDiagnosis['location']>]
}>()
const { w, openSourceLabel } = useWorkbenchI18n()
const feedback = ref('')
watch(
  () => props.diagnosis.fingerprint,
  () => {
    feedback.value = ''
  },
)
async function copy() {
  feedback.value = w(
    (await copyText(formatDiagnosisReport(props.diagnosis))) ? 'copied' : 'copyFailed',
  )
}
</script>

<template>
  <article class="tech-card wb-card wb-stack" role="status">
    <div class="wb-row">
      <strong :class="diagnosis.category === 'flow_gate' ? 'wb-warn' : 'wb-bad'">{{
        w(diagnosis.category)
      }}</strong>
      <code class="wb-pill font-mono-tech">#{{ diagnosis.fingerprint }}</code>
      <span v-if="diagnosis.step" class="wb-pill">{{ diagnosis.step }}</span>
    </div>
    <p>{{ diagnosis.summary }}</p>
    <div class="wb-row">
      <button
        v-if="diagnosis.location"
        class="wb-button font-mono-tech"
        @click="emit('open-source', diagnosis.location)"
      >
        {{ openSourceLabel(`${diagnosis.location.file}:${diagnosis.location.line}`) }}
      </button>
      <button class="wb-button wb-primary" @click="emit('fix', diagnosis.actionHint)">
        {{ w('fix') }} ·
        {{
          w(
            (
              {
                open_macros: 'editMacros',
                open_params: 'params',
                open_logs: 'logs',
                open_config: 'sources',
                resume: 'resume',
              } as const
            )[diagnosis.actionHint],
          )
        }}
      </button>
      <button class="wb-button" @click="copy">{{ w('report') }}</button>
      <span v-if="feedback">{{ feedback }}</span>
    </div>
    <p v-for="suggestion in diagnosis.suggestions" :key="suggestion" class="wb-muted">
      {{ suggestion }}
    </p>
    <details v-if="diagnosis.excerpt.length">
      <summary>{{ w('logs') }}</summary>
      <pre class="wb-log font-mono-tech">{{ diagnosis.excerpt.join('\n') }}</pre>
    </details>
  </article>
</template>
