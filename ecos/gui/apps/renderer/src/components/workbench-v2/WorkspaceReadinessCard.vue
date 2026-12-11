<script setup lang="ts">
import { computed } from 'vue'
import { eccFlowStepKey, type WorkspaceCheckResult } from '@ecos-studio/shared'
import { useWorkbenchI18n } from './workbenchV2I18n'
import { readinessJumps, jumpLabel, type DiagnosticJump } from './diagnosticActions'
import { localizeReadinessSummary } from './diagnosticCopy'
import type { FailureDiagnosis } from './failureDiagnosis'
const props = defineProps<{
  result?: WorkspaceCheckResult
  busy?: 'fast' | 'deep'
  diagnosis?: FailureDiagnosis
}>()
const emit = defineEmits<{
  check: [mode: 'fast' | 'deep']
  jump: [jump: DiagnosticJump]
}>()
const { label } = useWorkbenchI18n()
const issues = computed(
  () =>
    props.result?.checks
      .filter(
        (c) =>
          ['blocker', 'warning', 'notice'].includes(c.status) &&
          !(
            props.diagnosis?.code === c.id &&
            eccFlowStepKey(props.diagnosis.causeStep ?? props.diagnosis.step ?? '') ===
              eccFlowStepKey(c.step ?? '')
          ),
      )
      .sort((a, b) => Number(b.status === 'blocker') - Number(a.status === 'blocker')) ??
    [],
)
const blockers = computed(() => issues.value.filter((c) => c.status === 'blocker').length)
const semantic = computed(() =>
  props.result?.mode === 'deep'
    ? props.result.checks.filter(
        (c) => c.category === 'semantics' && ['pass', 'unverified'].includes(c.status),
      )
    : [],
)
function itemSummary(item: NonNullable<WorkspaceCheckResult['checks']>[number]) {
  const diag = props.result?.diagnostics.find(
    (d) =>
      (d.code === item.id || d.id === item.id) &&
      (!item.step || !d.cause_step || d.cause_step === item.step),
  )
  return localizeReadinessSummary(diag?.code ?? item.id, item.summary, diag?.facts, label)
}
</script>
<template>
  <article
    v-if="
      result?.availability === 'checked' && result.status !== 'ready' && issues.length
    "
    class="tech-card readiness"
    role="status"
  >
    <strong
      >{{
        blockers
          ? label(
              `${blockers} readiness blocker${blockers === 1 ? '' : 's'}`,
              `${blockers} 项就绪阻塞`,
            )
          : label('Workspace ready with warnings', '工作区就绪，有警告')
      }}
      <template v-if="blockers && result.earliestBlockedStep">
        · {{ label('Earliest impact', '最早影响') }}
        {{ result.earliestBlockedStep }}</template
      ></strong
    >
    <ul>
      <li v-for="(item, i) in issues" :key="i">
        <span class="check-summary" :title="itemSummary(item)">{{
          itemSummary(item)
        }}</span>
        <code v-if="item.step">{{ item.step }}</code>
        <button
          v-for="jump in readinessJumps(item, result.diagnostics)"
          :key="jump.action.id"
          class="wb-button"
          @click="emit('jump', jump)"
        >
          {{ jumpLabel(jump, label) }}
        </button>
      </li>
    </ul>
    <p v-for="(item, i) in semantic" :key="i">{{ item.summary }}</p>
    <button class="wb-button" :disabled="!!busy" @click="emit('check', 'fast')">
      {{ label('Re-check', '重新检查') }}
    </button>
    <button class="wb-button" :disabled="!!busy" @click="emit('check', 'deep')">
      <i v-if="busy === 'deep'" class="pi pi-spinner pi-spin" />
      {{ label('Deep Check', '深度检查') }}
    </button>
  </article>
</template>
<style scoped>
.readiness {
  padding: 10px 14px;
}
.readiness ul {
  padding: 0;
  margin: 6px 0;
}
.readiness li {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-block: 2px;
}
.check-summary {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.readiness li button,
.readiness code {
  flex-shrink: 0;
}
.readiness code {
  border-radius: 4px;
  background: var(--bg-secondary);
  padding: 1px 4px;
}
.readiness button {
  margin-inline-start: 5px;
}
</style>
