<script setup lang="ts">
import type {
  AiFailureTriageSummary,
  AiActionSuggestion,
  AiRepairFieldSpec,
} from '@ecos/ai-core'
import AiDiagnosticActions from './AiDiagnosticActions.vue'
defineProps<{ triage: AiFailureTriageSummary; busy?: boolean }>()
defineEmits<{
  askAi: [prompt: string]
  action: [action: AiActionSuggestion]
  applyRepair: [payload: { fields: AiRepairFieldSpec[]; rerunFromStep?: string | null }]
}>()
</script>
<template>
  <section class="ecos-ai card" aria-label="失败诊断" :aria-busy="busy">
    <h3>{{ triage.plainConclusion }}</h3>
    <dl>
      <dt>原因</dt>
      <dd>{{ triage.rootCauseLabel }}</dd>
      <dt>下一步</dt>
      <dd>{{ triage.recommendedNextStep }}</dd>
      <template v-if="triage.fallbackStep"
        ><dt>备选方案</dt>
        <dd>{{ triage.fallbackStep }}</dd></template
      >
    </dl>
    <AiDiagnosticActions
      :data="triage"
      :busy="busy"
      @ask-ai="$emit('askAi', triage.quickPrompt)"
      @action="$emit('action', $event)"
      @apply-repair="$emit('applyRepair', $event)"
    />
  </section>
</template>
<style scoped src="./card.css"></style>
