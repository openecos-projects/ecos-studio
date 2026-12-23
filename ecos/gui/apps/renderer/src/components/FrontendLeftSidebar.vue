<template>
  <div class="frontend-sidebar flex h-full bg-(--bg-sidebar)">
    <div class="flex min-h-0 flex-col">
      <nav
        class="flex min-h-0 w-[64px] flex-1 shrink-0 flex-col overflow-y-auto border-r border-(--border-subtle) bg-(--bg-sidebar) py-3"
        aria-label="Frontend flow navigation"
      >
        <button
          v-if="!isExpandedFrontendView && drawerCollapsed"
          ref="expandDrawerButton"
          type="button"
          class="mx-auto mb-2 grid size-8 shrink-0 place-items-center rounded-md text-(--text-secondary) hover:bg-(--bg-secondary) hover:text-(--text-primary)"
          aria-label="Expand flow overview"
          title="Expand flow overview"
          aria-expanded="false"
          @click="toggleDrawer"
        >
          <i class="ri-side-bar-line text-base" aria-hidden="true" />
        </button>
        <router-link
          v-for="stage in sidebarStages"
          :key="stage.path"
          :to="workspaceStageLink(stage.path)"
          class="group relative mx-1 mb-1 flex flex-col items-center justify-center rounded-md py-3 transition-colors hover:bg-(--bg-secondary)"
          :aria-current="currentStage === stage.path ? 'page' : undefined"
          :class="[
            currentStage === stage.path
              ? 'bg-(--accent-soft) text-(--accent-color)'
              : 'text-(--text-secondary)',
          ]"
        >
          <span
            v-if="currentStage === stage.path"
            class="absolute inset-y-2.5 left-0 w-0.5 rounded-full bg-(--accent-color)"
            aria-hidden="true"
          />

          <span class="relative">
            <i
              :class="stage.icon"
              class="mb-1.5 inline-block text-xl"
              aria-hidden="true"
            />
            <i
              v-if="!stage.virtual && normalizedState(stage.state) === 'success'"
              class="ri-checkbox-circle-fill absolute -top-1 -right-1 rounded-full bg-(--bg-secondary) text-[10px] text-(--success-color)"
              aria-label="Completed"
            />
            <i
              v-else-if="!stage.virtual && normalizedState(stage.state) === 'running'"
              class="ri-loader-4-line absolute -top-1 -right-1 animate-spin rounded-full bg-(--bg-secondary) text-[10px] text-(--accent-color)"
              aria-label="Running"
            />
            <i
              v-else-if="!stage.virtual && normalizedState(stage.state) === 'pending'"
              class="ri-time-line absolute -top-1 -right-1 rounded-full bg-(--bg-secondary) text-[10px] text-(--text-secondary)"
              aria-label="Pending"
            />
            <i
              v-else-if="!stage.virtual && normalizedState(stage.state) === 'failed'"
              class="ri-error-warning-fill absolute -top-1 -right-1 rounded-full bg-(--bg-secondary) text-[10px] text-(--danger-color)"
              aria-label="Failed"
            />
            <i
              v-else-if="!stage.virtual && normalizedState(stage.state) === 'incomplete'"
              class="ri-indeterminate-circle-fill absolute -top-1 -right-1 rounded-full bg-(--bg-secondary) text-[10px] text-(--warn-color)"
              aria-label="Incomplete"
            />
          </span>

          <span class="scale-90 text-center text-[9px] leading-tight font-bold uppercase">
            {{ stage.label }}
          </span>
        </router-link>
      </nav>
      <FrontendRunControl
        v-if="!showWorkspaceProgressPanel"
        compact
        v-model="activeRunMode"
        :busy="flowRunControlBusy"
        :flow-result="flowResult"
        @run="handleRunFlow"
      />
    </div>

    <aside
      v-if="showWorkspaceProgressPanel"
      class="flex w-[216px] max-w-[260px] min-w-[196px] shrink-0 flex-col overflow-hidden border-r border-(--border-subtle) bg-(--bg-primary)"
      aria-label="Frontend flow overview"
    >
      <header
        class="flex items-center gap-2 border-b border-(--border-subtle) px-3 py-2.5"
      >
        <i class="ri-flow-chart text-base text-(--text-secondary)" aria-hidden="true" />
        <h3 class="flex-1 text-xs font-semibold text-(--text-primary)">Flow Overview</h3>
        <button
          ref="collapseDrawerButton"
          type="button"
          class="grid size-6 shrink-0 place-items-center rounded-md text-(--text-secondary) hover:bg-(--bg-secondary) hover:text-(--text-primary)"
          aria-label="Collapse flow overview"
          title="Collapse flow overview"
          aria-expanded="true"
          @click="toggleDrawer"
        >
          <i class="ri-arrow-left-double-line text-base" aria-hidden="true" />
        </button>
      </header>

      <section
        class="border-b border-(--border-subtle) bg-(--bg-secondary) px-3 py-2"
        aria-label="Frontend flow status summary"
      >
        <div class="flex items-center gap-1.5 text-[11px] whitespace-nowrap tabular-nums">
          <strong class="mr-auto font-semibold text-(--text-primary)">
            {{ flowStats.success }}/{{ flowStats.total }} done
          </strong>
          <span
            v-if="flowStats.failed > 0"
            class="rounded-sm bg-(--danger-bg) px-1.5 text-(--danger-color)"
          >
            {{ flowStats.failed }} fail
          </span>
          <span
            v-if="flowStats.ongoing > 0"
            class="rounded-sm bg-(--accent-soft) px-1.5 text-(--accent-color)"
          >
            {{ flowStats.ongoing }} run
          </span>
        </div>

        <div
          class="mt-1.5 h-1 overflow-hidden rounded-full bg-(--border-subtle)"
          role="progressbar"
          aria-label="Frontend flow completion"
          :aria-valuenow="Math.round(flowProgressPercent)"
        >
          <div
            class="h-full rounded-full bg-(--accent-color)"
            :style="{ width: `${flowProgressPercent}%` }"
          />
        </div>
      </section>

      <div class="min-h-0 flex-1 overflow-y-auto">
        <div
          v-if="runStages.length === 0"
          class="flex h-full items-center justify-center px-4 text-center"
        >
          <div>
            <i
              class="ri-file-list-3-line text-3xl text-(--text-secondary) opacity-50"
              aria-hidden="true"
            />
            <p class="mt-2 text-[11px] text-(--text-secondary)">No flow data available</p>
          </div>
        </div>

        <div v-else class="space-y-1 p-3">
          <FrontendStageGroup
            v-for="(stage, index) in runStages"
            :key="stage.path"
            :stage="stage"
            :active="currentStage === stage.path"
            :failed="['failed', 'incomplete'].includes(normalizedState(stage.state))"
          >
            <router-link
              :to="workspaceStageLink(stage.path)"
              class="group relative flex items-center gap-3 rounded-lg p-2 transition-colors hover:bg-(--bg-secondary)"
              :class="{
                'bg-(--bg-secondary)': normalizedState(stage.state) === 'running',
                'bg-(--accent-soft)': currentStage === stage.path,
              }"
            >
              <span
                v-if="index < runStages.length - 1"
                class="absolute top-[42px] left-[22px] h-[calc(100%-34px)] w-0.5"
                :class="
                  normalizedState(stage.state) === 'success'
                    ? 'bg-(--success-color)/50'
                    : normalizedState(stage.state) === 'running'
                      ? 'bg-(--accent-color)'
                      : 'bg-(--border-color)'
                "
                aria-hidden="true"
              />

              <span class="relative shrink-0">
                <span
                  v-if="normalizedState(stage.state) === 'success'"
                  class="flex h-[30px] w-[30px] items-center justify-center rounded-full border border-(--success-color) bg-(--success-bg)"
                >
                  <i
                    class="ri-check-line text-sm text-(--success-color)"
                    aria-hidden="true"
                  />
                </span>
                <span
                  v-else-if="normalizedState(stage.state) === 'running'"
                  class="flex h-[30px] w-[30px] items-center justify-center rounded-full border border-(--accent-color) bg-(--accent-soft)"
                >
                  <i
                    class="ri-loader-4-line animate-spin text-sm text-(--accent-color)"
                    aria-hidden="true"
                  />
                </span>
                <span
                  v-else-if="normalizedState(stage.state) === 'failed'"
                  class="flex h-[30px] w-[30px] items-center justify-center rounded-full border border-(--danger-color) bg-(--danger-bg)"
                >
                  <i
                    class="ri-close-line text-sm text-(--danger-color)"
                    aria-hidden="true"
                  />
                </span>
                <span
                  v-else-if="normalizedState(stage.state) === 'incomplete'"
                  class="flex h-[30px] w-[30px] items-center justify-center rounded-full border border-(--warn-color) bg-(--warn-bg)"
                >
                  <i
                    class="ri-indeterminate-circle-fill text-sm text-(--warn-color)"
                    aria-hidden="true"
                  />
                </span>
                <span
                  v-else
                  class="flex h-[30px] w-[30px] items-center justify-center rounded-full border border-(--border-subtle) bg-(--bg-secondary)"
                >
                  <i :class="stage.icon" class="text-[10px] text-(--text-secondary)" />
                </span>
              </span>

              <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                <span class="flex items-center gap-2">
                  <strong
                    class="truncate text-[12px]"
                    :class="stageLabelClass(stage.state)"
                  >
                    {{ stage.label }}
                  </strong>
                </span>
                <span
                  v-if="
                    normalizedState(stage.state) === 'success' &&
                    (stage.runtime || stage['peak memory (mb)'])
                  "
                  class="font-mono-tech flex items-center gap-3 text-[10px] text-(--text-secondary) tabular-nums"
                >
                  <span v-if="stage['peak memory (mb)']">
                    <i class="ri-ram-line" aria-hidden="true" />
                    {{ stage['peak memory (mb)'].toFixed(1) }} MB
                  </span>
                  <span v-if="stage.runtime">
                    <i class="ri-time-line" aria-hidden="true" />
                    {{ stage.runtime }}
                  </span>
                </span>
              </span>

              <i
                v-if="!stageSections(stage.path).length"
                class="ri-arrow-right-s-line shrink-0 text-(--text-secondary) opacity-0 transition-opacity group-hover:opacity-100"
                aria-hidden="true"
              />
            </router-link>
          </FrontendStageGroup>
        </div>
      </div>

      <FrontendRunControl
        v-model="activeRunMode"
        :busy="flowRunControlBusy"
        :flow-result="flowResult"
        @run="handleRunFlow"
      />
    </aside>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import FrontendRunControl from './frontend/FrontendRunControl.vue'
import { useRoute } from 'vue-router'
import FrontendStageGroup from './frontend/FrontendStageGroup.vue'
import { sectionLink, stageSections } from './frontend/frontendSections'
import { useCurrentStage } from '@/composables/useCurrentStage'
import type { FlowRunModeKey } from '@/composables/useFlowRunMode'
import { useFlowRunner } from '@/composables/useFlowRunner'
import { useFlowStages, type FlowStage } from '@/composables/useFlowStages'
import { useWorkspace } from '@/composables/useWorkspace'

type FrontendSidebarStage = FlowStage & { virtual?: boolean }
type DisplayState = 'success' | 'running' | 'failed' | 'incomplete' | 'pending'

const route = useRoute()
const { currentStage } = useCurrentStage()
const { flowStages, hasOngoingRunStage, refreshFlowStages, setFirstRunStepOngoing } =
  useFlowStages()
const { isRunning, runAllFlow } = useFlowRunner()
const { ensureApiReady } = useWorkspace()
const activeRunMode = ref<FlowRunModeKey>('run')
const drawerStorageKey = 'ecos.frontend.progressDrawerCollapsed'
const drawerCollapsed = ref(readDrawerPreference())
const expandDrawerButton = ref<HTMLButtonElement | null>(null)
const collapseDrawerButton = ref<HTMLButtonElement | null>(null)

const runStages = computed(() =>
  flowStages.value.filter((stage) => stage.group === 'run'),
)
const sidebarStages = computed<FrontendSidebarStage[]>(() => {
  const stages = flowStages.value
    .filter((stage) => stage.path !== 'tech')
    .map((stage) => (stage.path === 'home' ? { ...stage, label: 'Home' } : stage))

  const srcStage = virtualStage('Src', 'src', 'ri-code-s-slash-line')
  const waveStage = virtualStage('Wave', 'wave', 'ri-pulse-line')
  const prepareIndex = stages.findIndex((stage) => stage.path.toLowerCase() === 'prepare')
  const srcIndex = prepareIndex >= 0 ? prepareIndex + 1 : Math.min(1, stages.length)
  const withSrc = [...stages.slice(0, srcIndex), srcStage, ...stages.slice(srcIndex)]
  const simIndex = withSrc.findIndex((stage) => stage.path.toLowerCase() === 'sim')
  if (simIndex < 0) return withSrc
  const waveIndex = simIndex + 1
  return [...withSrc.slice(0, waveIndex), waveStage, ...withSrc.slice(waveIndex)]
})

const isExpandedFrontendView = computed(() =>
  ['src', 'wave'].includes(currentStage.value.toLowerCase()),
)
const showWorkspaceProgressPanel = computed(
  () => !isExpandedFrontendView.value && !drawerCollapsed.value,
)
const flowRunControlBusy = computed(() => isRunning.value || hasOngoingRunStage.value)

const flowStats = computed(() => {
  const states = runStages.value.map((stage) => normalizedState(stage.state))
  return {
    total: states.length,
    success: states.filter((state) => state === 'success').length,
    ongoing: states.filter((state) => state === 'running').length,
    failed: states.filter((state) => state === 'failed' || state === 'incomplete').length,
  }
})
const flowProgressPercent = computed(() =>
  flowStats.value.total === 0
    ? 0
    : (flowStats.value.success / flowStats.value.total) * 100,
)
const flowResult = computed(() => {
  if (flowStats.value.total === 0) return 'none'
  if (flowStats.value.failed > 0) return 'failed'
  if (flowStats.value.success === flowStats.value.total) return 'success'
  if (flowStats.value.ongoing > 0) return 'running'
  return 'none'
})

function readDrawerPreference(): boolean {
  try {
    return localStorage.getItem(drawerStorageKey) === 'true'
  } catch {
    return false
  }
}

async function toggleDrawer(): Promise<void> {
  drawerCollapsed.value = !drawerCollapsed.value
  try {
    localStorage.setItem(drawerStorageKey, String(drawerCollapsed.value))
  } catch {
    // Keep the drawer usable when storage is unavailable.
  }
  await nextTick()
  const toggle = drawerCollapsed.value ? expandDrawerButton : collapseDrawerButton
  toggle.value?.focus()
}

function virtualStage(label: string, path: string, icon: string): FrontendSidebarStage {
  return {
    label,
    path,
    icon,
    group: 'run',
    tool: '',
    state: '',
    runtime: '',
    'peak memory (mb)': 0,
    virtual: true,
  }
}

function workspaceStageLink(stagePath: string) {
  return sectionLink(stagePath, route.query)
}

function normalizedState(state: string): DisplayState {
  switch (state.trim().toLowerCase()) {
    case 'success':
    case 'completed':
      return 'success'
    case 'ongoing':
    case 'running':
      return 'running'
    case 'invalid':
    case 'failed':
      return 'failed'
    case 'incomplete':
      return 'incomplete'
    default:
      return 'pending'
  }
}

function stageLabelClass(state: string): string {
  switch (normalizedState(state)) {
    case 'success':
      return 'text-(--success-color)'
    case 'running':
      return 'text-(--accent-color)'
    case 'failed':
      return 'text-(--danger-color)'
    case 'incomplete':
      return 'text-(--warn-color)'
    default:
      return 'text-(--text-primary)'
  }
}

async function handleRunFlow(rerun: boolean): Promise<void> {
  if (flowRunControlBusy.value) return
  if (!(await ensureApiReady())) {
    await refreshFlowStages()
    return
  }

  setFirstRunStepOngoing({ resetAll: rerun })
  await runAllFlow({ rerun: rerun })
  await refreshFlowStages()
}
</script>

<style scoped>
.frontend-sidebar :deep(.frontend-run-footer) {
  background: var(--bg-sidebar);
}

.frontend-sidebar :deep(.frontend-run-button),
.frontend-sidebar :deep(.frontend-run-mode__item.is-active) {
  background: var(--accent-solid);
  color: var(--accent-text);
}

.frontend-sidebar :deep(.frontend-run-button:hover:not(:disabled)) {
  background: color-mix(in srgb, var(--accent-solid) 88%, var(--bg-primary));
}
</style>
