<script setup lang="ts">
import Dialog from 'primevue/dialog'
import type { WorkspaceCheckResult } from '@ecos-studio/shared'
import type { DiagnosticJump } from './diagnosticActions'
import type { FailureAction, FailureDiagnosis } from './failureDiagnosis'
import WorkspaceReadinessCard from './WorkspaceReadinessCard.vue'
import JobFailureCard from './JobFailureCard.vue'
import { useWorkbenchI18n } from './workbenchV2I18n'
const panel = defineModel<'failure' | 'readiness'>()
defineProps<{
  diagnosis?: FailureDiagnosis
  readiness?: WorkspaceCheckResult
  checking?: 'fast' | 'deep'
}>()
const emit = defineEmits<{
  check: [mode: 'fast' | 'deep']
  jump: [jump: DiagnosticJump]
  bundle: []
  agent: []
  analysis: []
  fix: [action: FailureAction]
  'inspect-step': [step: string]
  'open-source': [location: NonNullable<FailureDiagnosis['location']>]
}>()
const { w, label } = useWorkbenchI18n()
function closeWith(action: () => void) {
  panel.value = undefined
  action()
}
</script>
<template>
  <Dialog
    v-if="panel"
    :visible="true"
    modal
    class="wb-dialog"
    :header="panel === 'failure' ? label('Run diagnosis', '运行诊断') : w('preflight')"
    @update:visible="panel = undefined"
  >
    <JobFailureCard
      v-if="panel === 'failure' && diagnosis"
      :diagnosis="diagnosis"
      @fix="closeWith(() => emit('fix', $event))"
      @jump="closeWith(() => emit('jump', $event))"
      @bundle="emit('bundle')"
      @agent="closeWith(() => emit('agent'))"
      @analysis="closeWith(() => emit('analysis'))"
      @inspect-step="closeWith(() => emit('inspect-step', $event))"
      @open-source="closeWith(() => emit('open-source', $event))"
    />
    <WorkspaceReadinessCard
      v-else-if="panel === 'readiness'"
      :result="readiness"
      :busy="checking"
      :diagnosis="diagnosis"
      @check="emit('check', $event)"
      @jump="closeWith(() => emit('jump', $event))"
    />
  </Dialog>
</template>
