<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { ui } from '@/i18n/messages'

import { computed, ref } from 'vue'
import { autopilotStatusLabel, type AutopilotStatus } from '@ecos/ai-core/autopilot'
import type { EccRuntimeOperation, WorkspaceCheckResult } from '@ecos-studio/shared'
import type { buildWorkspaceJourney } from './workspaceJourney'
import WorkspaceRunProgress from './WorkspaceRunProgress.vue'
import { useI18n } from '@/i18n'
import ReplayControl from '@/components/workbench/ReplayControl.vue'
import type { FlowKpi } from '@/components/workspace-dashboard/flowKpiData'
import type { AnalysisTab, WorkbenchTab } from './workbenchNavigation'
import { mhz } from './analysis/analysisFormat'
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

const props = defineProps<{
  name: string
  pdk?: string
  frequency?: number | null
  items: TelemetryItem[]
  status?:
    | 'running'
    | 'failed'
    | 'stopped'
    | 'cancelled'
    | 'stale'
    | 'awaiting_manual_macros'
  statusStep?: string
  statusDetail?: string
  journey?: ReturnType<typeof buildWorkspaceJourney>
  operation?: EccRuntimeOperation
  tail?: string
  stoppable?: boolean
  opening?: boolean
  issues?: WorkspaceCheckResult['checks']
  busy: boolean
  guided?: boolean
  activeAutopilot?: { sessionId: string; status: string } | null
  activeTuning?: { sessionId: string; status: string; currentRound?: number } | null
  closureRecommended?: boolean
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
  inspectStatus: []
  diagnosis: []
  readiness: []
  autopilot: []
  stop: []
  tune: []
  compare: []
  setBaseline: []
  switchWorkspace: [id: string]
  navigate: [tab: WorkbenchTab, analysis?: AnalysisTab]
  toggleSpec: []
  aiTools: []
}>()
const menu = ref<HTMLDetailsElement>()
const menuTrigger = ref<HTMLElement>()
const { t } = useI18n()
const { w, label } = useWorkbenchI18n()
const autopilotLabel = computed(() => {
  if (props.activeAutopilot) return ui('AI 托管中')
  if (props.status === 'running') return ui('交由 AI 接管')
  if (props.resumable || props.status === 'failed') return ui('AI 托管')
  return ui('AI 托管流片')
})
const autopilotTitle = computed(() => {
  if (props.activeAutopilot) return ui('点击查看当前 AI 托管进度')
  if (props.status === 'running')
    return ui(
      '当前有手动流程运行中：点击进入 AI 托管页面，可一键接管当前运行，不会中断或重跑',
    )
  if (props.resumable || props.status === 'failed')
    return ui('进入 AI 托管页（支持从当前进度续接或全新托管）')
  return ui('进入 AI 托管页（摸底→实现→修复→签核）')
})
const autopilotStatusText = computed(() =>
  props.activeAutopilot
    ? ui(autopilotStatusLabel(props.activeAutopilot.status as AutopilotStatus))
    : '',
)
const issueSummary = computed(() => {
  const issues = props.issues ?? []
  const blockers = issues.filter((issue) => issue.status === 'blocker').length
  const warnings = issues.filter((issue) => issue.status === 'warning').length
  if (blockers)
    return label(`${blockers} blocker${blockers === 1 ? '' : 's'}`, `${blockers} 项阻塞`)
  if (warnings)
    return label(`${warnings} warning${warnings === 1 ? '' : 's'}`, `${warnings} 项警告`)
  return label(
    `${issues.length} notice${issues.length === 1 ? '' : 's'}`,
    `${issues.length} 项提示`,
  )
})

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
          <span v-if="frequency" :title="`${frequency} MHz`">{{ mhz(frequency) }}</span>
          <template v-else>{{ w('tuneClock') }}</template>
        </button>
        <WorkspaceRunProgress
          v-if="status === 'running' && journey"
          :journey="journey"
          :operation="operation"
          :tail="tail"
        />
        <button
          v-else-if="status && status !== 'running'"
          class="wb-button wb-pill run-status"
          :class="status === 'failed' ? 'wb-bad' : 'wb-warn'"
          :title="statusDetail || w(status)"
          :disabled="status === 'awaiting_manual_macros' && (busy || opening)"
          @click="status === 'stale' ? emit('action', 'refresh') : emit('inspectStatus')"
        >
          {{
            status === 'awaiting_manual_macros'
              ? label('Awaiting Macros', '等待宏布局')
              : w(status)
          }}<template v-if="status === 'failed' && statusStep">
            · {{ stepTitleFor(statusStep) }}</template
          >
        </button>
        <button
          v-if="issues?.length && status !== 'running'"
          class="wb-button wb-pill readiness-status"
          :class="
            issues.some((issue) => issue.status === 'blocker') ? 'wb-bad' : 'wb-warn'
          "
          :title="w('preflight')"
          @click="emit('readiness')"
        >
          {{ issueSummary }}
        </button>
      </div>
      <div
        v-if="!guided"
        class="workbench-ai-controls"
        role="group"
        :aria-label="ui('AI Autopilot')"
      >
        <button
          class="wb-button wb-pill ai-autopilot-entry"
          :class="{
            'wb-good': !!activeAutopilot,
            'wb-warn': !activeAutopilot && status === 'running',
          }"
          :title="autopilotTitle"
          @click="emit('autopilot')"
        >
          <span v-if="activeAutopilot" class="ai-status-dot" aria-hidden="true" /><i
            v-else
            class="ri-rocket-line"
          />
          {{ autopilotLabel }}
          <template v-if="activeAutopilot"> · {{ autopilotStatusText }}</template>
        </button>
      </div>
      <div class="workbench-command-actions">
        <template v-if="status === 'running'">
          <button class="wb-button" @click="emit('navigate', 'logs')">
            {{ w('logsShort') }}
          </button>
          <button class="wb-button wb-bad" :disabled="!stoppable" @click="emit('stop')">
            {{ w('stop') }}
          </button>
        </template>
        <button
          type="button"
          class="wb-button ai-tools-entry"
          :class="{
            'wb-good': activeTuning,
            'wb-warn': !activeTuning && closureRecommended,
          }"
          @click="emit('aiTools')"
        >
          <span v-if="activeTuning" class="ai-status-dot" aria-hidden="true" />
          {{ ui('AI 调参与收敛') }}
          <template v-if="activeTuning">
            ·
            {{
              activeTuning.status === 'awaiting_approval' ? ui('待批准') : ui('进行中')
            }}
          </template>
          <template v-else-if="closureRecommended"> {{ ui('· 建议收敛') }}</template>
        </button>
        <button
          v-show="status !== 'running'"
          class="wb-button flow-run-start-button"
          :class="{ 'wb-primary': !guided }"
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
              v-if="status === 'failed'"
              class="wb-button"
              @click="selectMenuAction(() => emit('diagnosis'))"
            >
              {{ label('Run diagnosis', '运行诊断') }}
            </button>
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
          @click="
            item.target === 'checklist'
              ? emit('navigate', 'signoff')
              : emit('navigate', 'analysis', analysisTabFor(item.target))
          "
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
.workbench-ai-controls {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  padding-inline-start: 6px;
  border-inline-start: 1px solid var(--border-color);
}
.ai-autopilot-entry,
.ai-tools-entry {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.ai-status-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: currentColor;
  box-shadow: 0 0 0 2px color-mix(in srgb, currentColor 22%, transparent);
}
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
