<template>
  <div class="workspace-route-view">
    <Transition name="motion-swap" mode="out-in">
      <FrontendWorkspaceView
        v-if="currentProject?.designTool === 'frontend'"
        key="frontend"
      />
      <HomeView v-else key="home" />
    </Transition>
  </div>
</template>

<script setup lang="ts">
import { useWorkspace } from '@/composables/useWorkspace'
import FrontendWorkspaceView from './FrontendWorkspaceView.vue'
import HomeView from './HomeView.vue'

const { currentProject } = useWorkspace()
</script>

<style scoped>
.workspace-route-view {
  display: flex;
  flex: 1 1 0%;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}
</style>
