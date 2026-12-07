<template>
  <div v-if="traces.length || actions.length || candidates.length" class="tool-trace">
    <details v-if="traces.length">
      <summary>MCP 调用 · {{ traces.length }}</summary>
      <details v-for="trace in traces" :key="trace.call.id" class="call">
        <summary>
          <code>{{ trace.call.name }}</code>
          <span class="badge">{{ trace.call.source }}</span>
          <span v-if="trace.result" :data-ok="trace.result.ok">
            {{ trace.result.ok ? 'OK' : 'ERR' }} · {{ trace.result.durationMs }} ms
          </span>
          <span v-else>执行中</span>
        </summary>
        <pre>{{ json(trace.call.args) }}</pre>
        <pre v-if="trace.result">{{ json(trace.result.result) }}</pre>
      </details>
    </details>
    <div v-if="actions.length" class="actions">
      <button
        v-for="action in actions"
        :key="action.id"
        type="button"
        :disabled="Boolean(store.visualBusy) || action.executed"
        :title="action.capturedPath ?? action.step"
        @click="store.executeVisualAction(action, context)"
      >
        <i
          :class="action.executed ? 'ri-check-line' : 'ri-focus-3-line'"
          aria-hidden="true"
        ></i>
        {{ action.needsViewerOpen ? '打开 Chip Viewer · ' : '' }}{{ action.label }}
      </button>
    </div>
    <article
      v-for="(candidate, index) in candidates"
      :key="`${candidate.candidateId}-${index}`"
      class="candidate"
    >
      <div class="candidate-header">
        <strong>候选参数</strong>
        <code>{{ candidate.candidateId }}</code>
      </div>
      <p>{{ candidate.summary }}</p>
      <details v-if="candidate.diffPreview !== undefined">
        <summary>比较变更</summary>
        <pre>{{ json(candidate.diffPreview) }}</pre>
      </details>
      <span v-if="candidate.adopted" class="badge">已采用</span>
      <template v-else-if="candidate.requiresConfirmation">
        <button
          v-if="confirming !== index"
          type="button"
          :disabled="!canAdopt"
          :title="canAdopt ? undefined : '采用候选参数需要 workspace-write 权限'"
          @click="confirming = index"
        >
          采用候选参数…
        </button>
        <div v-else class="confirmation">
          <p>将这些参数写入当前 Workspace？</p>
          <button type="button" :disabled="!canAdopt" @click="adopt(candidate)">
            确认采用
          </button>
          <button type="button" @click="confirming = null">取消</button>
        </div>
      </template>
    </article>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type {
  CopilotCandidateCard,
  CopilotVisualAction,
  CopilotWindowContext,
} from '@ecos-studio/shared'
import { useCopilotStore, type CopilotTrace } from '@/stores/copilotStore'

const props = defineProps<{
  traces: CopilotTrace[]
  actions: CopilotVisualAction[]
  candidates: CopilotCandidateCard[]
  context: CopilotWindowContext | null
  activeStep?: string | null
}>()
const store = useCopilotStore()
const confirming = ref<number | null>(null)
const canAdopt = computed(
  () =>
    !store.busy &&
    store.status?.config.mode === 'byok' &&
    store.status.config.policy === 'workspace-write',
)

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
