<template>
  <section
    v-if="criticalPaths && (criticalPaths.setup.length || criticalPaths.hold.length)"
    class="timing-paths-card"
  >
    <header class="timing-subheader">
      <h3>{{ t('timingCriticalPathsCriticalPaths') }}</h3>
      <span class="timing-hint">{{
        t('timingCriticalPathsWorstSlackFirstStageDelayWaterfall')
      }}</span>
    </header>
    <p v-if="truncationNote" class="timing-truncation-note">
      <i class="ri-information-line" aria-hidden="true" />
      <span>{{ truncationNote }}</span>
    </p>
    <div v-for="group in pathGroups" :key="group.id" class="timing-path-group">
      <h4>
        {{ group.title }} · {{ group.paths.length }} {{ t('timingCriticalPathsPaths') }}
      </h4>
      <article
        v-for="path in group.paths"
        :key="path.id"
        class="timing-path-card"
        :class="{
          'layout-match':
            selection?.instanceName &&
            path.stages.some((s) => stageInstance(s.pin) === selection?.instanceName),
        }"
      >
        <button
          v-if="focusPath"
          type="button"
          class="timing-path-focus"
          :title="t('chipViewerHighlight')"
          :aria-label="t('chipViewerHighlight')"
          @click="focusPath(path)"
        >
          <i class="ri-focus-3-line" aria-hidden="true" />
        </button>
        <button
          v-if="path.slackNs !== null && path.slackNs < 0"
          type="button"
          class="timing-path-focus"
          :title="t('askAgent')"
          :aria-label="t('askAgent')"
          @click="diagnosePath(group.id, path)"
        >
          <i class="ri-sparkling-2-line" aria-hidden="true" />
        </button>
        <details>
          <summary>
            <strong>{{ path.id.split(':').slice(1).join(':') || path.id }}</strong>
            <span :class="slackClass(path.slackNs)"
              >{{ formatSlack(path.slackNs) }} ns</span
            >
            <small
              >{{ path.stageCount }} {{ t('timingCriticalPathsStages') }}
              {{ path.corner }}</small
            >
            <small v-if="path.pathGroup"
              >{{ t('timingCriticalPathsGroup') }} {{ path.pathGroup }}</small
            >
            <span v-if="path.startPoint || path.endPoint" class="timing-path-endpoints"
              >{{ path.startPoint || '—' }} → {{ path.endPoint || '—' }}</span
            >
          </summary>
          <div class="timing-path-waterfall" aria-hidden="true">
            <span
              v-for="(stage, index) in path.stages"
              :key="`${path.id}-${index}`"
              :style="{ flexGrow: Math.max(stage.delayNs ?? 0, 0.01) }"
              :title="stageTitle(stage, index)"
            />
          </div>
          <div class="timing-path-stage-scroll">
            <table
              class="timing-path-stages"
              :aria-label="t('timingCriticalPathsPathStages', { path: path.id })"
            >
              <thead>
                <tr>
                  <th scope="col">{{ t('timingCriticalPathsPin') }}</th>
                  <th scope="col">{{ t('timingCriticalPathsCell') }}</th>
                  <th scope="col">{{ t('timingCriticalPathsDelayNs') }}</th>
                  <th scope="col">{{ t('timingCriticalPathsArrivalNs') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="(stage, index) in path.stages"
                  :key="`${path.id}-stage-${index}`"
                >
                  <td>
                    {{ stage.pin || t('timingCriticalPathsStageN', { n: index + 1 }) }}
                  </td>
                  <td>
                    <LayoutInspectButton
                      v-if="workspacePath && stageInstance(stage.pin)"
                      :workspace-path="workspacePath"
                      step="sta"
                      kind="instance"
                      :name="stageInstance(stage.pin)"
                      >{{ stage.cell || stageInstance(stage.pin) }}</LayoutInspectButton
                    ><template v-else>{{ stage.cell || '—' }}</template>
                  </td>
                  <td>{{ formatDelay(stage.delayNs) }}</td>
                  <td>{{ formatDelay(stage.arrivalNs) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </details>
      </article>
    </div>
  </section>
</template>

<script setup lang="ts">
import LayoutInspectButton from '@/components/LayoutInspectButton.vue'
import { stageInstance, layoutSelectionKey } from '../layoutProbe'
import { computed, inject } from 'vue'
import { useAskAgent } from '@/composables/useAskAgent'
import { useI18n } from '@/i18n'
import type {
  StaCriticalPath,
  StaCriticalPathsModel,
  StaPathStage,
} from '../flow-insights/flowInsightsData'
import { formatDelay, formatSlack, slackClass } from './timingFormat'

const props = defineProps<{
  workspacePath?: string
  criticalPaths: StaCriticalPathsModel | null
  focusPath?: (path: StaCriticalPath) => void
  /** Corner attribution shown in the group titles, e.g. the worst-slack corner. */
  setupCorner?: string | null
  holdCorner?: string | null
}>()

const selection = inject(layoutSelectionKey, undefined)
const { t } = useI18n()

const { askAgent } = useAskAgent()

function diagnosePath(type: string, path: StaCriticalPath) {
  askAgent({
    title: path.id,
    workspacePath: props.workspacePath,
    prompt: t('askAgentTimingPrompt', {
      type,
      corner: path.corner ?? '—',
      slack: path.slackNs ?? '—',
      start: path.startPoint || '—',
      end: path.endPoint || '—',
      stages: path.stageCount,
    }),
  })
}

const pathGroups = computed<
  Array<{ id: string; title: string; paths: StaCriticalPath[] }>
>(() => {
  const groups: Array<{ id: string; title: string; paths: StaCriticalPath[] }> = []
  if (props.criticalPaths?.setup.length) {
    groups.push({
      id: 'setup',
      title: `${t('timingWorstSetup')}${props.setupCorner ? ` @ ${props.setupCorner}` : ''}`,
      paths: props.criticalPaths.setup,
    })
  }
  if (props.criticalPaths?.hold.length) {
    groups.push({
      id: 'hold',
      title: `${t('timingWorstHold')}${props.holdCorner ? ` @ ${props.holdCorner}` : ''}`,
      paths: props.criticalPaths.hold,
    })
  }
  return groups
})

// Projection truncation truth: the preview carries issueCount/issuesTruncated;
// the GUI states the bound instead of assuming a tool-side path limit.
const truncationNote = computed(() => {
  const model = props.criticalPaths
  if (!model?.issuesTruncated) return ''
  const shown = model.setup.length + model.hold.length
  const total = model.issueCount
  return typeof total === 'number' && total > shown
    ? t('timingCriticalPathsShowingTheShownWorstSlackIssuesOf', { shown, total })
    : t('timingCriticalPathsShowingTheShownWorstSlackIssuesThe', { shown })
})

function stageTitle(stage: StaPathStage, index: number): string {
  const pin = stage.pin || t('timingCriticalPathsStageN', { n: index + 1 })
  const cell = stage.cell ? ` · ${stage.cell}` : ''
  return `${pin}${cell} · ${formatDelay(stage.delayNs)}`
}
</script>

<style scoped>
.timing-path-focus {
  float: right;
  padding: 4px 8px;
  color: var(--accent-color);
  border-radius: 4px;
}

.timing-paths-card {
  background: color-mix(in srgb, var(--bg-primary) 74%, transparent);
  border: 1px solid var(--border-color);
  border-radius: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px;
}

.timing-subheader {
  align-items: center;
  display: flex;
  gap: 8px;
  justify-content: space-between;
}

.timing-subheader h3 {
  color: var(--text-primary);
  font-size: 12px;
  margin: 0;
}

.timing-hint {
  color: var(--text-secondary);
  font-size: 9px;
}

.timing-truncation-note {
  align-items: center;
  background: color-mix(in srgb, var(--accent-color) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent-color) 30%, transparent);
  border-radius: 6px;
  color: var(--text-secondary);
  display: flex;
  font-size: 10px;
  gap: 6px;
  margin: 0;
  padding: 6px 8px;
}

.timing-path-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.timing-path-group h4 {
  color: var(--text-primary);
  font-size: 11px;
  margin: 0;
}

.timing-path-card {
  border: 1px solid var(--border-color);
  border-radius: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
}

.timing-path-card summary {
  align-items: baseline;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  cursor: pointer;
  list-style: none;
}

.timing-path-card summary::before {
  content: '▸';
  color: var(--text-secondary);
}

.timing-path-card details[open] summary::before {
  content: '▾';
}

.timing-path-endpoints {
  color: var(--text-secondary);
  flex-basis: 100%;
  overflow-wrap: anywhere;
  font-size: 12px;
}

.timing-path-card summary strong {
  color: var(--text-primary);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.timing-path-card summary span {
  font-variant-numeric: tabular-nums;
}

.timing-path-card summary span.is-good {
  color: var(--success-color);
}

.timing-path-card summary span.is-bad {
  color: var(--danger-color);
}

.timing-path-card summary span.is-missing {
  color: var(--text-secondary);
}

.timing-path-card summary small {
  color: var(--text-secondary);
  font-size: 11px;
}

.timing-path-waterfall {
  display: flex;
  gap: 1px;
  height: 10px;
  margin: 10px 0;
  overflow: hidden;
}

.timing-path-waterfall span {
  background: color-mix(in srgb, var(--accent-color, #3b82f6) 70%, transparent);
  min-width: 2px;
}

.timing-path-waterfall span:nth-child(odd) {
  background: color-mix(in srgb, var(--accent-color, #3b82f6) 42%, transparent);
}

.timing-path-stage-scroll {
  max-height: 320px;
  overflow: auto;
}

.timing-path-stages {
  border-collapse: collapse;
  color: var(--text-secondary);
  font-size: 12px;
  width: 100%;
}

.timing-path-stages th,
.timing-path-stages td {
  border-bottom: 1px solid var(--border-color);
  padding: 6px 8px;
  text-align: left;
}

.timing-path-stages th {
  background: var(--bg-secondary);
  position: sticky;
  top: 0;
}

.timing-path-stages td:nth-child(n + 3) {
  font-variant-numeric: tabular-nums;
  text-align: right;
  white-space: nowrap;
}
</style>
<style scoped>
.layout-match {
  outline: 2px solid var(--accent-color, #278db5);
}
</style>

<style scoped>
.timing-path-stages tbody tr {
  position: relative;
}
.timing-path-stages tbody tr :deep(button::after) {
  content: '';
  position: absolute;
  inset: 0;
  cursor: pointer;
}
</style>
