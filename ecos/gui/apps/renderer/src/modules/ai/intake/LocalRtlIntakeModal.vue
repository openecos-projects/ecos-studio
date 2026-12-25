<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { ref } from 'vue'
import { requestWorkspaceWizard } from '@/utils/workspaceNavigation'
import DesktopAiDialog from '../DesktopAiDialog.vue'
import SimpleRtlIntakeForm from './SimpleRtlIntakeForm.vue'

const emit = defineEmits<{ close: [] }>()
const busy = ref(false)
const error = ref('')

function switchToCustomWizard() {
  emit('close')
  requestWorkspaceWizard({ initialConfig: { designTool: 'backend' } })
}
</script>

<template>
  <DesktopAiDialog
    :title="ui('本地 RTL 极简流片')"
    :busy="busy"
    :error="error"
    @close="emit('close')"
  >
    <SimpleRtlIntakeForm
      :show-error="false"
      show-switch-custom
      @update:busy="busy = $event"
      @update:error="error = $event"
      @close="emit('close')"
      @switch-custom="switchToCustomWizard"
    />
  </DesktopAiDialog>
</template>
