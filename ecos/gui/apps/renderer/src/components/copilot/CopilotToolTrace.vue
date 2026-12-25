<template>
  <div
    v-if="
      traces.length ||
      actions.length ||
      candidates.length ||
      captures.length ||
      sweepComparisons?.length
    "
    class="tool-trace"
  >
    <CopilotParetoPanel
      v-for="(comparison, index) in sweepComparisons"
      :key="index"
      :comparison="comparison"
      :policy="store.status?.config.policy"
      :preview-unavailable="previewUnavailable(comparison.baselineWorkspaceId)"
      @preview="
        store.previewSweepCandidate(
          comparison.baselineWorkspaceId,
          $event,
          context,
          activeStep,
        )
      "
    />
    <details v-if="traces.length">
      <summary>{{ ui('MCP 调用 ·') }} {{ traces.length }}</summary>
      <details v-for="trace in traces" :key="trace.call.id" class="call">
        <summary>
          <code>{{ trace.call.name }}</code>
          <span class="badge">{{ trace.call.source }}</span>
          <span v-if="trace.result" :data-ok="trace.result.ok">
            {{ trace.result.ok ? 'OK' : 'ERR' }} · {{ trace.result.durationMs }} ms
          </span>
          <span v-else>{{ ui('执行中') }}</span>
        </summary>
        <pre>{{ json(trace.call.args) }}</pre>
        <pre v-if="trace.result">{{ json(trace.result.result) }}</pre>
      </details>
    </details>
    <details v-for="capture in captures" :key="capture.id" class="capture">
      <summary>
        <i class="ri-image-line" aria-hidden="true"></i>
        {{ ui('版图截图') }} <span class="badge">{{ stepTitleFor(capture.step) }}</span>
        <span v-if="capture.width && capture.height" class="badge">
          {{ capture.width }} × {{ capture.height }}
        </span>
      </summary>
      <p class="capture-path">{{ capture.outputPath }}</p>
      <img
        v-if="capture.dataUrl?.startsWith('data:image/png;base64,')"
        :src="capture.dataUrl"
        :alt="ui('{0} 版图截图', stepTitleFor(capture.step))"
        loading="lazy"
      />
      <button
        type="button"
        :disabled="Boolean(store.visualBusy)"
        @click="store.openCapture(capture, context)"
      >
        {{ ui('在版图视图中查看') }}
      </button>
    </details>
    <div v-if="actions.length" class="actions">
      <AiActionChips
        v-if="chips.length"
        :actions="chips"
        :disabled="!!store.visualBusy"
        @select="jump"
      />
      <p v-if="actionError" role="alert">{{ actionError }}</p>
      <button
        v-for="action in otherActions"
        :key="action.id"
        type="button"
        :disabled="Boolean(store.visualBusy) || action.executed"
        :title="action.capturedPath ?? stepTitleFor(action.step)"
        @click="store.executeVisualAction(action, context)"
      >
        <i
          :class="action.executed ? 'ri-check-line' : 'ri-focus-3-line'"
          aria-hidden="true"
        ></i>
        {{ action.needsViewerOpen ? ui('打开版图视图 ·') + ' ' : '' }}{{ action.label }}
      </button>
    </div>
    <article
      v-for="(candidate, index) in candidates"
      :key="`${candidate.candidateId}-${index}`"
      class="candidate"
    >
      <div class="candidate-header">
        <strong>{{ ui('候选参数') }}</strong>
        <code>{{ candidate.candidateId }}</code>
      </div>
      <p>{{ candidate.summary }}</p>
      <details v-if="candidate.diffPreview !== undefined">
        <summary>{{ ui('比较变更') }}</summary>
        <pre>{{ json(candidate.diffPreview) }}</pre>
      </details>
      <span v-if="candidate.adopted" class="badge">{{ ui('已采用') }}</span>
      <template v-else-if="candidate.requiresConfirmation">
        <button
          v-if="confirming !== index"
          type="button"
          :disabled="!canAdopt"
          :title="canAdopt ? undefined : ui('采用候选参数需要 workspace-write 权限')"
          @click="confirming = index"
        >
          {{ ui('采用候选参数…') }}
        </button>
        <div v-else class="confirmation">
          <p>{{ ui('将这些参数写入当前 Workspace？') }}</p>
          <button type="button" :disabled="!canAdopt" @click="adopt(candidate)">
            {{ ui('确认采用') }}
          </button>
          <button type="button" @click="confirming = null">{{ ui('取消') }}</button>
        </div>
      </template>
    </article>
  </div>
</template>

<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { ui } from '@/i18n/messages'

import { computed, ref } from 'vue'
import { normalizeAiEvent, type AiActionSuggestion } from '@ecos/ai-core'
import { AiActionChips } from '@ecos/ai-ui'
import '@ecos/ai-ui/styles/tokens.css'
import type {
  CopilotCandidateCard,
  CopilotSweepComparison,
  CopilotToolTrace,
  CopilotVisualAction,
  CopilotWindowContext,
} from '@ecos-studio/shared'
import { useCopilotStore, type CopilotTurnView } from '@/stores/copilotStore'
import { useCopilotActions } from './useCopilotActions'
import CopilotParetoPanel from './CopilotParetoPanel.vue'

const props = defineProps<{
  traces: CopilotToolTrace[]
  captures: CopilotTurnView['captures']
  actions: CopilotVisualAction[]
  candidates: CopilotCandidateCard[]
  sweepComparisons?: CopilotSweepComparison[]
  context: CopilotWindowContext | null
  activeStep?: string | null
}>()
const store = useCopilotStore()
const chips = computed(() =>
  props.actions.flatMap((action, seq) => {
    if (
      action.kind !== 'focusTarget' ||
      action.args.zoomPadding !== undefined ||
      !props.context?.projectId
    )
      return []
    const { payload } = normalizeAiEvent(
      { type: 'visual.action', action },
      {
        scope: { projectId: props.context.projectId, contextGeneration: 0 },
        runId: action.id,
        seq,
        timestamp: '',
      },
    )
    return payload.type === 'action_suggestions' ? [...payload.actions] : []
  }),
)
const otherActions = computed(() =>
  props.actions.filter((a) => !chips.value.some((chip) => chip.id === a.id)),
)
const { dispatch, actionError } = useCopilotActions(
  () => store.status?.activeContext.workspacePath,
)
async function jump(chip: AiActionSuggestion) {
  const action = props.actions.find((a) => a.id === chip.id)
  if (
    action &&
    chip.layoutTarget &&
    (await dispatch(chip, props.context?.workspacePath))
  ) {
    action.executed = true
    action.needsViewerOpen = false
  }
}
const confirming = ref<number | null>(null)
const canAdopt = computed(
  () =>
    !store.busy &&
    store.status?.config.mode === 'byok' &&
    store.status.config.sourceKind !== 'offline' &&
    store.status.config.policy === 'workspace-write',
)

function previewUnavailable(baselineWorkspaceId: string): string {
  if (store.busy || store.refreshing || store.clearing)
    return ui('等待当前 Copilot 操作完成')
  if (store.status?.config.mode !== 'byok') return ui('预览采纳需要 BYOK 模式')
  if (
    !props.context?.workspacePath ||
    props.context.workspacePath !== store.status.activeContext.workspacePath ||
    baselineWorkspaceId !== store.status.activeContext.workspaceId
  )
    return ui('请打开基线 Workspace')
  return ''
}

function json(value: unknown): string {
  return typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? '')
}

function adopt(candidate: CopilotCandidateCard): void {
  confirming.value = null
  void store.confirmAdoptCandidate(candidate, props.activeStep)
}
</script>

<style scoped>
.tool-trace {
  display: grid;
  gap: 8px;
  font-size: 12px;
}
details,
.candidate {
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 7px;
}
details summary {
  cursor: pointer;
  overflow-wrap: anywhere;
}
.call {
  border: 0;
  padding-bottom: 0;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 240px;
  overflow: auto;
  font-size: 11px;
}
.badge,
.call span {
  margin-inline-start: 4px;
  color: var(--text-secondary);
}
.call [data-ok='false'] {
  color: var(--error-color, #da6565);
}
.capture > :not(summary) {
  margin-top: 6px;
}
.capture-path {
  overflow-wrap: anywhere;
  color: var(--text-secondary);
}
.capture img {
  display: block;
  max-width: 100%;
  max-height: 220px;
  border-radius: 4px;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.candidate {
  display: grid;
  gap: 6px;
  background: var(--bg-secondary);
}
.candidate-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  overflow-wrap: anywhere;
}
p {
  margin: 0;
}
button {
  justify-self: start;
  color: var(--text-primary);
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 4px 7px;
  cursor: pointer;
}
button:disabled {
  cursor: default;
  opacity: 0.5;
}
.confirmation {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  align-items: center;
}
</style>
