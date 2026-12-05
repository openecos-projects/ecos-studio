<template>
  <div class="frontend-sidebar flex h-full bg-(--bg-sidebar)">
    <div class="flex min-h-0 flex-col">
      <nav
        class="flex min-h-0 w-[64px] flex-1 shrink-0 flex-col overflow-y-auto border-r border-(--border-subtle) bg-(--bg-sidebar) py-3"
        aria-label="Frontend flow navigation"
      >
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
      class="flex w-[240px] max-w-[300px] min-w-[200px] shrink-0 flex-col overflow-hidden border-r border-(--border-subtle) bg-(--bg-primary)"
      aria-label="Frontend flow overview"
    >
      <header class="border-b border-(--border-subtle) px-4 py-4">
        <div class="flex items-center gap-3">
          <i class="ri-flow-chart text-xl text-(--text-secondary)" aria-hidden="true" />
          <div>
            <h3 class="text-[14px] font-semibold text-(--text-primary)">
              Frontend Workspace
            </h3>
            <p class="mt-0.5 text-[11px] text-(--text-secondary)">
              Frontend Verification Flow
            </p>
          </div>
        </div>
      </header>

      <section
        class="border-b border-(--border-subtle) bg-(--bg-secondary) px-4 py-3"
        aria-label="Frontend flow status summary"
      >
        <div class="grid grid-cols-4 gap-2">
          <div
            class="flex flex-col items-center rounded-lg border border-(--border-subtle) bg-(--success-bg) p-2"
          >
            <strong
              class="font-mono-tech text-[14px] text-(--success-color) tabular-nums"
              >{{ flowStats.success }}</strong
            >
            <span class="text-[8px] text-(--success-color) uppercase">Done</span>
          </div>
          <div
            class="flex flex-col items-center rounded-lg border border-(--border-subtle) bg-(--accent-soft) p-2"
          >
            <strong
              class="font-mono-tech text-[14px] text-(--accent-color) tabular-nums"
              >{{ flowStats.ongoing }}</strong
            >
            <span class="text-[8px] text-(--accent-color) uppercase">Run</span>
          </div>
          <div
            class="flex flex-col items-center rounded-lg border border-(--border-subtle) bg-(--danger-bg) p-2"
          >
            <strong
              class="font-mono-tech text-[14px] text-(--danger-color) tabular-nums"
              >{{ flowStats.failed }}</strong
            >
            <span class="text-[8px] text-(--danger-color) uppercase">Fail</span>
          </div>
          <div
            class="flex flex-col items-center rounded-lg border border-(--border-subtle) bg-(--bg-secondary) p-2"
          >
            <strong
              class="font-mono-tech text-[14px] text-(--text-secondary) tabular-nums"
              >{{ flowStats.pending }}</strong
            >
            <span class="text-[8px] text-(--text-secondary)/80 uppercase">Wait</span>
          </div>
        </div>

        <div class="mt-3">
          <div class="mb-1.5 flex items-center justify-between">
            <span class="text-[10px] text-(--text-secondary) uppercase"
              >Total Progress</span
            >
            <strong class="font-mono-tech text-[11px] text-(--accent-color) tabular-nums">
              {{ flowStats.success }}/{{ flowStats.total }}
            </strong>
          </div>
          <div class="h-1.5 overflow-hidden rounded-full bg-(--bg-primary)">
            <div
              class="h-full rounded-full bg-(--accent-color)"
              :style="{ width: `${flowProgressPercent}%` }"
            />
          </div>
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
          <router-link
            v-for="(stage, index) in runStages"
            :key="stage.path"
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
                <span
                  v-if="normalizedState(stage.state) === 'running'"
                  class="h-1.5 w-1.5 animate-pulse rounded-full bg-(--accent-color)"
                  aria-hidden="true"
                />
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
              class="ri-arrow-right-s-line shrink-0 text-(--text-secondary) opacity-0 transition-opacity group-hover:opacity-100"
              aria-hidden="true"
            />
          </router-link>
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
import { computed, ref } from 'vue'
import FrontendRunControl from './frontend/FrontendRunControl.vue'
import { useRoute } from 'vue-router'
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
const showWorkspaceProgressPanel = computed(() => !isExpandedFrontendView.value)
const flowRunControlBusy = computed(() => isRunning.value || hasOngoingRunStage.value)

const flowStats = computed(() => {
  const states = runStages.value.map((stage) => normalizedState(stage.state))
  return {
    total: states.length,
    success: states.filter((state) => state === 'success').length,
    ongoing: states.filter((state) => state === 'running').length,
    failed: states.filter((state) => state === 'failed' || state === 'incomplete').length,
    pending: states.filter((state) => state === 'pending').length,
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
  return { path: `/workspace/${stagePath}`, query: route.query }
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

.frontend-sidebar :deep(.frontend-run-mode__menu) {
  box-shadow: var(--shadow-popover);
}

.frontend-sidebar :deep(.status-dot:first-child) {
  border-color: var(--success-color);
}

.frontend-sidebar :deep(.status-dot:last-child) {
  border-color: var(--danger-color);
}
</style>
