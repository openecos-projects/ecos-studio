<template>
  <Transition name="motion-swap" mode="out-in">
    <FrontendWorkspaceView
      v-if="currentProject?.designTool === 'frontend'"
      key="frontend"
    />
    <HomeView v-else key="home" />
  </Transition>
</template>

<script setup lang="ts">
import { useWorkspace } from '@/composables/useWorkspace'
import FrontendWorkspaceView from './FrontendWorkspaceView.vue'
import HomeView from './HomeView.vue'

const { currentProject } = useWorkspace()
</script>
