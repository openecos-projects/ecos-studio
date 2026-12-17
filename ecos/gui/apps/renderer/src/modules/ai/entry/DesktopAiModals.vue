<script setup lang="ts">
import { defineAsyncComponent } from 'vue'
import { activeEntry } from './desktopAiActions'
const LocalRtlIntakeModal = defineAsyncComponent(
  () => import('../intake/LocalRtlIntakeModal.vue'),
)
const DesktopRtlStudioModal = defineAsyncComponent(
  () => import('../rtl-studio/DesktopRtlStudioModal.vue'),
)
</script>
<template>
  <LocalRtlIntakeModal
    v-if="activeEntry?.id === 'local_intake'"
    @close="activeEntry = undefined"
  />
  <DesktopRtlStudioModal
    v-else-if="activeEntry"
    :example="activeEntry.id === 'local_example'"
    :project-root="activeEntry.projectRoot"
    :initial-prompt="activeEntry.initialPrompt"
    @close="activeEntry = undefined"
  />
</template>
