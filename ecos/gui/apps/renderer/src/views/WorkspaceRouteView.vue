<template>
  <FrontendWorkspaceView v-if="currentProject?.designTool === 'frontend'" />
  <HomeView v-else-if="isHomeRoute" />
  <WorkspaceView v-else />
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue'
import { useRoute } from 'vue-router'
import { useWorkspace } from '@/composables/useWorkspace'
import FrontendWorkspaceView from './FrontendWorkspaceView.vue'

const HomeView = defineAsyncComponent(() => import('./HomeView.vue'))
const WorkspaceView = defineAsyncComponent(() => import('./WorkspaceView.vue'))

const route = useRoute()
const { currentProject } = useWorkspace()

const isHomeRoute = computed(() => {
  return String(route.params.step || '') === '' || route.path.endsWith('/home')
})
</script>
