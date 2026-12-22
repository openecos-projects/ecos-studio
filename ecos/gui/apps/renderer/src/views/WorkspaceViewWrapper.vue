<template>
  <div class="workspace-view">
    <main :key="workspaceViewKey" class="workspace-main">
      <FrontendLeftSidebar
        v-if="showLeftSidebar && currentProject?.designTool === 'frontend'"
      />
      <div class="workspace-body">
        <div class="workspace-editor">
          <router-view />
        </div>
      </div>
    </main>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, provide, shallowRef, watch } from 'vue'
import { sectionBadgesKey } from '@/components/frontend/frontendSections'
import { onBeforeRouteLeave, useRoute } from 'vue-router'
import {
  clearFrontendSourceDraftSession,
  frontendSourceDraftScope,
} from '@/components/frontendSourceDraftStore'
import FrontendLeftSidebar from '../components/FrontendLeftSidebar.vue'
import { clearHomeSnapshotCache } from '../composables/useHomeSnapshots'
import { clearStepDashboardDataCache } from '../composables/useStepDashboardData'
import { useWorkspace } from '../composables/useWorkspace'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { isActiveWorkspaceRoute } from '@/utils/workspaceNavigation'

const { currentProject, workspaceSession, restoreActiveWorkspaceFileScope } =
  useWorkspace()
provide(sectionBadgesKey, shallowRef({}))
const route = useRoute()
const backendWorkspaceSession = useBackendWorkspaceSession()
const backgroundOperations = useBackgroundOperationStore()
const showLeftSidebar = computed(() => route.path !== '/workspace/projects')
const workspaceViewKey = computed(() =>
  frontendSourceDraftScope(currentProject.value?.path, workspaceSession.value.sessionId),
)
let wrapperActive = true
let restoreToken = 0

watch(
  () =>
    [
      currentProject.value?.path ?? '',
      workspaceSession.value.sessionId,
      workspaceSession.value.state,
    ] as const,
  ([path, sessionId, state], previous) => {
    const [previousPath, previousSessionId, previousState] = previous
    const pathChanged = path !== previousPath
    const activeSessionReplaced =
      state === 'active' &&
      (sessionId !== previousSessionId || previousState !== 'active')
    if (pathChanged || activeSessionReplaced) {
      restoreToken += 1
      if (pathChanged || sessionId !== previousSessionId) {
        clearFrontendSourceDraftSession(
          frontendSourceDraftScope(previousPath, previousSessionId),
        )
      }
      if (path) backendWorkspaceSession.clearWorkspace(path)
      backendWorkspaceSession.clear()
      if (path && currentProject.value?.designTool !== 'frontend') {
        void backendWorkspaceSession.start(path, {
          forceRefresh: activeSessionReplaced,
        })
        // Replacing a Workspace session (for example after Update Workspace)
        // invalidates any previous runtime projection. Reconcile it here so a
        // transient unknown projection cannot keep the Run button spinning.
        void backgroundOperations.refresh()
      }
    }
  },
)

function restoreScopeAndStartBackendSession(path: string): void {
  const token = ++restoreToken
  const isBackend = currentProject.value?.designTool !== 'frontend'
  const sessionId = workspaceSession.value.sessionId
  void (async () => {
    await restoreActiveWorkspaceFileScope?.()
    if (
      token !== restoreToken ||
      !wrapperActive ||
      !isActiveWorkspaceRoute(route.path) ||
      currentProject.value?.path !== path ||
      workspaceSession.value.sessionId !== sessionId
    ) {
      return
    }
    if (isBackend) {
      void backendWorkspaceSession.start(path)
    }
  })()
}

watch(
  () => isActiveWorkspaceRoute(route.path),
  (active, wasActive) => {
    if (!active || wasActive) return
    const path = currentProject.value?.path
    if (!path) return
    restoreScopeAndStartBackendSession(path)
  },
)

onMounted(() => {
  const path = currentProject.value?.path
  if (path && isActiveWorkspaceRoute(route.path)) {
    restoreScopeAndStartBackendSession(path)
  }
})

onBeforeRouteLeave(() => {
  wrapperActive = false
  clearFrontendSourceDraftSession(workspaceViewKey.value)
  backendWorkspaceSession.dispose()
  clearStepDashboardDataCache()
  clearHomeSnapshotCache()
})

onUnmounted(() => {
  wrapperActive = false
})
</script>

<style scoped>
.workspace-view {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  overflow-x: hidden;
  overflow-y: hidden;
  background: var(--bg-primary);
  color: var(--text-primary);
}

.workspace-main {
  display: flex;
  flex: 1;
  overflow: hidden;
  position: relative;
  width: 100%;
  min-height: 0;
  min-width: 0;
}

.workspace-body {
  display: flex;
  flex: 1 1 0%;
  min-width: 0;
  min-height: 0;
  height: 100%;
}

.workspace-editor {
  display: flex;
  flex: 1 1 0%;
  min-width: 0;
  min-height: 0;
  height: 100%;
}

.workspace-editor > :deep(*) {
  flex: 1 1 0%;
  min-width: 0;
  min-height: 0;
  height: 100%;
}

@media (max-width: 1630px) {
  .workspace-main {
    max-width: 100vw;
  }
}
</style>
