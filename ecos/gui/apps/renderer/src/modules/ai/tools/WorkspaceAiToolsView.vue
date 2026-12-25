<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { computed, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { isActiveAutopilotStatus, type AutopilotStatus } from '@ecos/ai-core/autopilot'
import { normalizeLocalPath, type ProjectManifest } from '@ecos-studio/shared'
import { useWorkbenchOverview } from '@/components/workbench-v2/useWorkbenchOverview'
import { useWorkspace } from '@/composables/useWorkspace'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { discoverProjectForWorkspace } from '@/utils/projectManagementRead'
import { shouldRecommendClosure } from '../closure/closureRecommendation'
import DesktopAutoClosureSection from '../closure/DesktopAutoClosureSection.vue'
import { activeEntry, useRunnerWorkspace } from '../runnerWorkspace'
import DesktopAutoTuningSection from '../tuning/DesktopAutoTuningSection.vue'
import { findActiveTuning } from './activeTuning'
import '@/components/workbench-v2/workbench.css'

const route = useRoute()
const router = useRouter()
const { currentProject } = useWorkspace()
const backendSession = useBackendWorkspaceSession()
const background = useBackgroundOperationStore()
const openWorkspace = useRunnerWorkspace()

const manifest = shallowRef<ProjectManifest>()
const workspacePath = computed(() => currentProject.value?.path)
const workspaceId = computed(() => {
  const path = workspacePath.value
  return manifest.value && path
    ? activeEntry(manifest.value, path)?.workspace_id
    : undefined
})
const projectRoot = computed(() => manifest.value?.root_path)
const overview = computed(() => backendSession.projection.data)
const { specMetrics, recipeMetrics } = useWorkbenchOverview(
  overview,
  shallowRef(undefined),
)
const activeTuning = computed(() =>
  findActiveTuning(background.runnerSessions, projectRoot.value, workspaceId.value),
)
const activeAutopilot = computed(() => {
  const normalizedRoot = projectRoot.value ? normalizeLocalPath(projectRoot.value) : ''
  if (!normalizedRoot || !workspaceId.value) return undefined
  return background.runnerSessions?.find(
    (item) =>
      item.kind === 'autopilot' &&
      normalizeLocalPath(item.projectRoot) === normalizedRoot &&
      item.workspaceId === workspaceId.value &&
      isActiveAutopilotStatus(item.status as AutopilotStatus),
  )
})
const closureRecommended = computed(() =>
  shouldRecommendClosure(
    specMetrics.value,
    recipeMetrics.value.utilization,
    recipeMetrics.value.overflow,
  ),
)

const contextError = ref('')
const openError = ref('')
watch(
  workspacePath,
  async (path, _, onCleanup) => {
    let stale = false
    onCleanup(() => {
      stale = true
    })
    manifest.value = undefined
    contextError.value = openError.value = ''
    if (!path || currentProject.value?.designTool === 'frontend') {
      contextError.value = '请先打开后端工作区。'
      return
    }
    try {
      const project = await discoverProjectForWorkspace(path)
      if (!project || project.project_type === 'frontend' || !activeEntry(project, path))
        throw Error(ui('请打开已注册到工程的后端工作区。'))
      if (!stale) manifest.value = project
    } catch (error) {
      if (!stale) contextError.value = String(error)
    }
  },
  { immediate: true },
)

const tabs = [
  { id: 'tuning', label: 'AI 自动调参' },
  { id: 'closure', label: 'ICS55 9T 自动收敛' },
] as const
type Tab = (typeof tabs)[number]['id']
const requestedId = computed(() =>
  typeof route.query.tuning === 'string' ? route.query.tuning : undefined,
)
const tab = computed<Tab>(() =>
  !requestedId.value && route.query.tab === 'closure' ? 'closure' : 'tuning',
)
function selectTuningSession(id: string) {
  void router.replace({ query: { ...route.query, tuning: id }, hash: route.hash })
}
function selectTab(id: Tab) {
  if (tab.value === id) return
  void router.replace({
    query: {
      ...route.query,
      tab: id,
      tuning: id === 'tuning' ? requestedId.value : undefined,
    },
  })
}
function moveTab(event: KeyboardEvent) {
  const next = {
    ArrowLeft: tab.value === 'tuning' ? 'closure' : 'tuning',
    ArrowRight: tab.value === 'tuning' ? 'closure' : 'tuning',
    Home: 'tuning',
    End: 'closure',
  } as const
  const id = next[event.key as keyof typeof next]
  if (!id) return
  event.preventDefault()
  selectTab(id)
  const tabList = event.currentTarget as HTMLElement
  tabList.querySelector<HTMLButtonElement>(`#ai-tools-tab-${id}`)?.focus()
}

async function openCandidate(id: string, signoff = false) {
  const root = projectRoot.value
  if (!root) return
  openError.value = ''
  try {
    await openWorkspace(root, id, signoff ? { tab: 'signoff' } : {})
  } catch (error) {
    if (
      projectRoot.value &&
      normalizeLocalPath(projectRoot.value) === normalizeLocalPath(root)
    )
      openError.value = String(error)
  }
}
</script>

<template>
  <div class="ai-tools wafer-grid-surface">
    <main class="ai-tools-content">
      <header>
        <button
          type="button"
          class="wb-button wb-primary"
          @click="router.push('/workspace/home')"
        >
          {{ ui('← 返回工作区 Flow') }}
        </button>
        <div class="ai-tools-title">
          <h1>{{ ui('AI 调参与收敛') }}</h1>
          <span v-if="manifest">{{ manifest.name }} / {{ workspaceId }}</span>
        </div>
        <button
          v-if="activeAutopilot"
          type="button"
          class="wb-button wb-pill wb-good"
          @click="
            router.push({
              path: '/workspace/autopilot',
              query: { session: activeAutopilot.sessionId },
            })
          "
        >
          {{ ui('AI 托管 · 运行中') }}
        </button>
      </header>

      <div
        class="ai-tools-tabs"
        role="tablist"
        :aria-label="ui('AI 调参与收敛')"
        @keydown="moveTab"
      >
        <button
          v-for="item in tabs"
          :id="`ai-tools-tab-${item.id}`"
          :key="item.id"
          type="button"
          class="wb-button"
          role="tab"
          :tabindex="tab === item.id ? 0 : -1"
          :aria-selected="tab === item.id"
          :aria-controls="`ai-tools-panel-${item.id}`"
          @click="selectTab(item.id)"
        >
          {{ ui(item.label) }}
          <span v-if="item.id === 'tuning' && activeTuning" class="wb-pill wb-good">
            {{
              activeTuning.status === 'awaiting_approval' ? ui('待批准') : ui('进行中')
            }}
          </span>
          <span
            v-if="item.id === 'closure' && closureRecommended"
            class="wb-pill wb-warn"
          >
            {{ ui('建议探索') }}
          </span>
        </button>
      </div>

      <p v-if="contextError || openError" role="alert">{{ contextError || openError }}</p>
      <section
        v-for="item in tabs"
        v-show="tab === item.id"
        :id="`ai-tools-panel-${item.id}`"
        :key="item.id"
        role="tabpanel"
        :aria-labelledby="`ai-tools-tab-${item.id}`"
      >
        <template v-if="tab === item.id && projectRoot && workspaceId">
          <DesktopAutoTuningSection
            v-if="item.id === 'tuning'"
            standalone
            :project-root="projectRoot"
            :workspace-id="workspaceId"
            :requested-id="requestedId"
            @select-session="selectTuningSession"
            @open-workspace="openCandidate"
          />
          <DesktopAutoClosureSection
            v-else
            standalone
            :project-root="projectRoot"
            :workspace-id="workspaceId"
            :metrics="specMetrics"
            :core-util="recipeMetrics.utilization"
            :overflow="recipeMetrics.overflow"
            @refresh="backendSession.refresh()"
            @open-workspace="openCandidate"
          />
        </template>
      </section>
    </main>
  </div>
</template>

<style scoped>
.ai-tools {
  height: 100%;
  min-height: 0;
  overflow: auto;
}
.ai-tools-content {
  display: grid;
  gap: 16px;
  max-width: 1320px;
  margin: 0 auto;
  padding: 20px clamp(16px, 3vw, 40px);
}
header,
.ai-tools-tabs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}
.ai-tools-title {
  flex: 1;
}
h1 {
  margin: 0;
  font-size: 22px;
}
.ai-tools-title span {
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}
.ai-tools-tabs {
  gap: 6px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-color);
}
.ai-tools-tabs [aria-selected='true'] {
  border-color: var(--accent-color);
  color: var(--accent-ink);
}
[role='alert'] {
  color: var(--error-color);
}
</style>
