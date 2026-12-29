<script setup lang="ts">
import { defineAsyncComponent } from 'vue'
import { activeEntry } from './desktopAiActions'
const LocalRtlIntakeModal = defineAsyncComponent(
  () => import('../intake/LocalRtlIntakeModal.vue'),
)
const DesktopDemoGalleryModal = defineAsyncComponent(
  () => import('../demos/DesktopDemoGalleryModal.vue'),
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
  <DesktopDemoGalleryModal
    v-else-if="activeEntry?.id === 'local_example'"
    @close="activeEntry = undefined"
  />
  <DesktopRtlStudioModal
    v-else-if="activeEntry"
    :project-root="activeEntry.projectRoot"
    :initial-prompt="activeEntry.initialPrompt"
    @close="activeEntry = undefined"
  />
</template>
