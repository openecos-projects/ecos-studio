<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { ref } from 'vue'
import type { ChipViewerFocusTargetKind } from '@ecos-studio/shared'
import { getStepMetadata } from '@/api/type'
import { chipViewerActions } from '@/composables/useChipViewerBridge'
const props = defineProps<{
  workspacePath?: string
  step: string
  kind?: ChipViewerFocusTargetKind
  name?: string
  id?: string
  overlay?: string
}>()
const error = ref('')
async function inspect() {
  if (!props.workspacePath) return
  error.value = ''
  try {
    await chipViewerActions.focusTarget({
      workspacePath: props.workspacePath,
      step: getStepMetadata(props.step)?.path ?? props.step,
      kind: props.kind ?? 'bbox',
      name: props.name,
      id: props.id,
      overlay: props.overlay,
    })
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  }
}
</script>
<template>
  <button v-if="workspacePath" type="button" class="wb-button" @click.stop="inspect">
    <slot>{{ ui('Inspect in Chip Viewer') }}</slot></button
  ><span v-if="error" role="alert">{{ error }}</span>
</template>
