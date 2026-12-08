<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from '@/i18n'
import ReplayControl from '@/components/workbench/ReplayControl.vue'
import type { FlowKpi } from '@/components/workspace-dashboard/flowKpiData'
import type { AnalysisTab, WorkbenchTab } from './workbenchNavigation'
import { analysisTabFor } from './workbenchNavigation'
import type { WorkbenchSpecScorecard } from './workbenchSpecScorecard'
import { useWorkbenchI18n } from './workbenchV2I18n'

export interface TelemetryItem extends Omit<FlowKpi, 'label'> {
  label: FlowKpi['label'] | null
  caption?: string
  delta?: { value: number; state: string }
}
type HeaderAction =
  | 'run'
  | 'resume'
  | 'range'
  | 'fork'
  | 'viewer'
  | 'preflight'
  | 'refresh'
  | 'reset'

defineProps<{
  name: string
  pdk?: string
  frequency?: number | null
  items: TelemetryItem[]
  status?: 'running' | 'failed' | 'stopped' | 'stale'
  busy: boolean
  resumable: boolean
  rangeAvailable: boolean
  viewerAvailable: boolean
  isBaseline?: boolean
  canSetBaseline?: boolean
  settingBaseline?: boolean
  baselineAvailable?: boolean
  projectAvailable?: boolean
  workspaces?: { id: string; name?: string; baseline: boolean; locked: boolean }[]
  workspaceId?: string
  switching?: boolean
  score: WorkbenchSpecScorecard
  specPanelOpen: boolean
}>()
const emit = defineEmits<{
  action: [action: HeaderAction]
  tune: []
  compare: []
  setBaseline: []
  projectConfig: []
  switchWorkspace: [id: string]
  navigate: [tab: WorkbenchTab, analysis?: AnalysisTab]
  toggleSpec: []
}>()
const menu = ref<HTMLDetailsElement>()
const menuTrigger = ref<HTMLElement>()
const { t } = useI18n()
const { w, label } = useWorkbenchI18n()

function closeMenu() {
  if (menu.value?.open) {
    menu.value.open = false
    menuTrigger.value?.focus()
  }
}
function selectMenuAction(action: () => void) {
  closeMenu()
  action()
}
function menuAction(action: HeaderAction) {
  selectMenuAction(() => emit('action', action))
}
function switchWorkspace(event: Event, selectedId?: string) {
  const input = event.target as HTMLSelectElement
  const id = input.value
  input.value = selectedId ?? ''
  if (id && id !== selectedId) emit('switchWorkspace', id)
}
</script>

<template>
  <header class="workbench-header flow-header">
    <div class="workbench-command-bar">
      <div class="identity">
        <h1 :title="name">{{ name }}</h1>
        <select
          v-if="workspaces && workspaces.length >= 2"
          class="wb-input workspace-switcher"
          :aria-label="w('switchWorkspace')"
          :value="workspaceId"
          :disabled="switching"
          @change="switchWorkspace($event, workspaceId)"
        >
          <option
            v-for="workspace in workspaces"
            :key="workspace.id"
            :value="workspace.id"
          >
            {{ workspace.id }}{{ workspace.name ? ` · ${workspace.name}` : ''
            }}{{ workspace.baseline ? ' ★' : ''
            }}{{ workspace.locked ? label(' [Locked]', ' [锁定]') : '' }}
          </option>
        </select>
        <span v-if="pdk" class="wb-pill" title="PDK">{{ pdk }}</span>
        <button
          class="wb-button wb-pill font-mono-tech"
          :title="w('inspectClock')"
          @click="emit('tune')"
        >
          {{ frequency ? `${frequency} MHz` : w('tuneClock') }}
        </button>
        <span
          v-if="status"
          class="wb-pill"
          :class="{
            'wb-bad': status === 'failed',
            'wb-warn': status === 'stopped' || status === 'stale',
          }"
        >
          {{ w(status) }}
        </span>
      </div>
      <div class="workbench-command-actions">
        <button
          class="wb-button wb-primary flow-run-start-button"
          :aria-busy="status === 'running'"
          :disabled="busy"
          @click="emit('action', 'run')"
        >
          {{ w('run') }}
        </button>
        <button
          v-if="resumable"
          class="wb-button"
          :disabled="busy"
          @click="emit('action', 'resume')"
        >
          {{ w('resumeShort') }}
        </button>
        <button
          v-if="viewerAvailable"
          class="wb-button"
          @click="emit('action', 'viewer')"
        >
          {{ w('viewer') }}
        </button>
        <ReplayControl />
        <details ref="menu" class="workbench-more" @keydown.esc.prevent.stop="closeMenu">
          <summary ref="menuTrigger" class="wb-button">{{ w('moreShort') }}</summary>
          <div class="wb-stack surface-popover">
            <button
              v-if="!resumable"
              class="wb-button"
              :disabled="busy"
              @click="menuAction('resume')"
            >
              {{ w('resume') }}
            </button>
            <button
              class="wb-button"
              :disabled="busy || !rangeAvailable"
              @click="menuAction('range')"
            >
              {{ w('range') }}
            </button>
            <button class="wb-button" :disabled="busy" @click="menuAction('fork')">
              {{ w('fork') }}
            </button>
            <button
              v-if="baselineAvailable"
              class="wb-button"
              @click="selectMenuAction(() => emit('compare'))"
            >
              {{ label('Compare vs Baseline', '与基准比较') }}
            </button>
            <button
              v-if="canSetBaseline && !isBaseline"
              class="wb-button"
              :disabled="settingBaseline"
              @click="selectMenuAction(() => emit('setBaseline'))"
            >
              {{ w('setBaseline') }}
            </button>
            <button
              v-if="projectAvailable"
              class="wb-button"
              @click="selectMenuAction(() => emit('projectConfig'))"
            >
              {{ label('Edit Project Config', '编辑项目配置') }}
            </button>
            <button
              v-for="action in ['preflight', 'refresh', 'reset'] as const"
              :key="action"
              class="wb-button"
              :disabled="busy && action === 'reset'"
              @click="menuAction(action)"
            >
              {{ w(action) }}
            </button>
            <button
              v-if="projectAvailable && !score.total"
              class="wb-button"
              :aria-expanded="specPanelOpen"
              :aria-controls="specPanelOpen ? 'workspace-spec-panel' : undefined"
              @click="selectMenuAction(() => emit('toggleSpec'))"
            >
              {{ w('specNotes') }}
            </button>
          </div>
        </details>
      </div>
    </div>
    <div class="workbench-metrics tabular-nums">
      <div class="workbench-metric-items">
        <button
          v-for="item in items"
          :key="item.id"
          class="wb-button flow-kpi"
          @click="emit('navigate', 'analysis', analysisTabFor(item.target))"
        >
          <span class="wb-muted">{{ item.label ? t(item.label) : item.caption }}</span>
          <strong
            class="font-mono-tech"
            :class="{
              'wb-good': item.tone === 'green',
              'wb-bad': item.tone === 'red',
              'wb-warn': item.tone === 'yellow' || item.tone === 'orange',
            }"
            >{{ item.valueLabel ? t(item.valueLabel) : item.value }}</strong
          >
          <small
            v-if="item.delta && item.delta.value !== 0"
            class="wb-pill"
            :class="{
              'wb-good': item.delta.state === 'improvement',
              'wb-bad': item.delta.state === 'regression',
            }"
            >Δ {{ item.delta.value > 0 ? '+' : ''
            }}{{ Number(item.delta.value.toPrecision(4)) }}</small
          >
        </button>
      </div>
      <button
        v-if="projectAvailable && score.total > 0"
        class="wb-button wb-pill workbench-spec-toggle"
        :class="{
          'wb-good': score.overall === 'pass',
          'wb-warn': score.overall === 'gap',
          'wb-muted': score.overall === 'pending' || score.overall === 'unset',
        }"
        :title="w('specNotes')"
        :aria-expanded="specPanelOpen"
        :aria-controls="specPanelOpen ? 'workspace-spec-panel' : undefined"
        @click="emit('toggleSpec')"
      >
        {{ w('spec') }} {{ score.passed }}/{{ score.total }}
      </button>
    </div>
  </header>
</template>

<style scoped>
.workbench-command-actions > :deep(.replay-entry) {
  min-height: 29px;
  padding: 5px 9px;
  background: var(--bg-tertiary);
  font-size: 12px;
  white-space: nowrap;
}

.workbench-command-actions > :deep(.replay-entry:hover) {
  color: var(--accent-ink);
}

.workbench-command-actions > :deep(.replay-entry:focus-visible) {
  outline: 2px solid var(--accent-color);
  outline-offset: 2px;
}
</style>
