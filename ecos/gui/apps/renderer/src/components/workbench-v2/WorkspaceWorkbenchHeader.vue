<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from '@/i18n'
import type { FlowKpi } from '@/components/workspace-dashboard/flowKpiData'
import WorkspaceJourneyStrip from './WorkspaceJourneyStrip.vue'
import type { buildWorkspaceJourney } from './workspaceJourney'
import type { AnalysisTab, WorkbenchTab } from './workbenchNavigation'
import { analysisTabFor } from './workbenchNavigation'
import { useWorkbenchI18n } from './workbenchV2I18n'
export interface TelemetryItem extends Omit<FlowKpi, 'label'> {
  label: FlowKpi['label'] | null
  caption?: string
  delta?: { value: number; state: string }
}
defineProps<{
  name: string
  revision?: number
  pdk?: string
  top?: string
  frequency?: number | null
  freshness?: string
  items: TelemetryItem[]
  journey: ReturnType<typeof buildWorkspaceJourney>
  busy: boolean
  running: boolean
  viewerAvailable: boolean
  baselineAvailable?: boolean
  projectAvailable?: boolean
  workspaces?: { id: string; name?: string; baseline: boolean; locked: boolean }[]
  workspaceId?: string
  switching?: boolean
}>()
const emit = defineEmits<{
  action: [
    action:
      | 'run'
      | 'resume'
      | 'range'
      | 'fork'
      | 'viewer'
      | 'preflight'
      | 'refresh'
      | 'reset',
  ]
  tune: []
  compare: []
  projectConfig: []
  switchWorkspace: [id: string]
  navigate: [tab: WorkbenchTab, analysis?: AnalysisTab]
}>()
const compact = ref(false)
const menu = ref<HTMLDetailsElement>()
const { t } = useI18n()
const { w, label } = useWorkbenchI18n()
function menuAction(action: 'preflight' | 'refresh' | 'reset') {
  menu.value?.removeAttribute('open')
  emit('action', action)
}
function exportReport() {
  menu.value?.removeAttribute('open')
  emit('navigate', 'signoff')
}
function switchWorkspace(event: Event, selectedId?: string) {
  const input = event.target as HTMLSelectElement
  const id = input.value
  input.value = selectedId ?? ''
  if (id && id !== selectedId) emit('switchWorkspace', id)
}
</script>

<template>
  <header class="flow-header wb-stack tech-card wb-card">
    <div class="wb-row identity">
      <h1 :title="name">{{ name }}</h1>
      <select
        v-if="workspaces && workspaces.length >= 2"
        class="wb-input workspace-switcher"
        :aria-label="w('switchWorkspace')"
        :value="workspaceId"
        :disabled="switching"
        @change="switchWorkspace($event, workspaceId)"
      >
        <option v-for="workspace in workspaces" :key="workspace.id" :value="workspace.id">
          {{ workspace.id }}{{ workspace.name ? ` · ${workspace.name}` : ''
          }}{{ workspace.baseline ? ' ★' : ''
          }}{{ workspace.locked ? label(' [Locked]', ' [锁定]') : '' }}
        </option>
      </select>
      <span v-if="revision !== undefined" class="wb-pill font-mono-tech"
        >r{{ revision }}</span
      >
      <template v-if="!compact">
        <span v-if="pdk" class="wb-pill" title="PDK">{{ pdk }}</span>
        <span v-if="top" class="wb-pill font-mono-tech">{{ top }}</span>
        <button
          class="wb-button font-mono-tech"
          :title="w('inspectClock')"
          @click="emit('tune')"
        >
          {{ frequency ? `${frequency} MHz` : w('tuneClock') }}
        </button>
        <span
          v-if="freshness"
          class="wb-pill"
          :class="freshness === 'current' ? 'wb-good' : 'wb-warn'"
          >{{
            freshness === 'current'
              ? label('Current', '当前')
              : label('Results need refresh', '结果需要刷新')
          }}</span
        >
      </template>
      <span class="wb-pill">{{ w(journey.state) }}</span>
      <button
        class="wb-button compact"
        :aria-pressed="compact"
        @click="compact = !compact"
      >
        {{ compact ? w('expanded') : w('compact') }}
      </button>
    </div>
    <div v-if="!compact" class="telemetry tabular-nums">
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
          v-if="item.delta"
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
    <div class="wb-row">
      <button
        class="wb-button wb-primary flow-run-start-button"
        :aria-busy="running"
        :disabled="busy"
        @click="emit('action', 'run')"
      >
        {{ w('run') }}
      </button>
      <button class="wb-button" :disabled="busy" @click="emit('action', 'resume')">
        {{ w('resume') }}
      </button>
      <button
        class="wb-button"
        :disabled="busy || !journey.total"
        @click="emit('action', 'range')"
      >
        {{ w('range') }}
      </button>
      <button class="wb-button" :disabled="busy" @click="emit('action', 'fork')">
        {{ w('fork') }}
      </button>
      <button
        class="wb-button"
        :disabled="!viewerAvailable"
        @click="emit('action', 'viewer')"
      >
        {{ w('viewer') }}
      </button>
      <button v-if="baselineAvailable" class="wb-button" @click="emit('compare')">
        {{ label('Compare vs Baseline', '与基准比较') }}
      </button>
      <button v-if="projectAvailable" class="wb-button" @click="emit('projectConfig')">
        {{ label('Edit Project Config', '编辑项目配置') }}
      </button>
      <details ref="menu" class="more">
        <summary class="wb-button">{{ w('more') }}</summary>
        <div class="wb-stack wb-card surface-popover">
          <button
            v-for="action in ['preflight', 'refresh', 'reset'] as const"
            :key="action"
            class="wb-button"
            :disabled="busy && action === 'reset'"
            @click="menuAction(action)"
          >
            {{ w(action) }}
          </button>
          <button class="wb-button" @click="exportReport">
            {{ w('exportReport') }}
          </button>
        </div>
      </details>
    </div>
    <WorkspaceJourneyStrip
      v-if="!compact"
      :journey="journey"
      :busy="busy"
      @run="emit('action', 'preflight')"
      @layout="emit('navigate', 'layout')"
      @logs="emit('navigate', 'logs')"
      @analysis="emit('navigate', 'analysis')"
    />
    <slot name="annotations" />
  </header>
</template>
<style scoped>
.identity h1 {
  font-size: 18px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.workspace-switcher {
  max-width: min(13rem, 32vw);
  min-width: 0;
  text-overflow: ellipsis;
}
@media (min-width: 1200px) {
  .identity {
    flex-wrap: nowrap;
  }
}
.compact {
  margin-inline-start: auto;
}
.telemetry {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
  gap: 6px;
}
.flow-kpi {
  border-radius: 12px;
  background-color: var(--bg-secondary);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 3px 6px;
  text-align: start;
}
.flow-kpi > span {
  flex-basis: 100%;
  font-size: 11px;
}
.more {
  position: relative;
}
.more > div {
  z-index: 3;
  position: absolute;
  inset-inline-end: 0;
  min-width: max-content;
}
</style>
