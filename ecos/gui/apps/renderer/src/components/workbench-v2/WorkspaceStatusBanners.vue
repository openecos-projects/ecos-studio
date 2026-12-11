<script setup lang="ts">
import { ref, computed, watchEffect } from 'vue'
import type { EccRuntimeOperation } from '@ecos-studio/shared'
import { isStoppedOperation, type buildWorkspaceJourney } from './workspaceJourney'
import type { FailureAction, FailureDiagnosis } from './failureDiagnosis'
import WorkspaceReadinessCard from './WorkspaceReadinessCard.vue'
import WorkspaceStoppedCard from './WorkspaceStoppedCard.vue'
import JobFailureCard from './JobFailureCard.vue'
import { useWorkbenchI18n } from './workbenchV2I18n'
const props = defineProps<{
  journey: ReturnType<typeof buildWorkspaceJourney>
  operation?: EccRuntimeOperation
  tail: string
  diagnosis?: FailureDiagnosis
  readiness?: import('@ecos-studio/shared').WorkspaceCheckResult
  checking?: 'fast' | 'deep'
  freshness?: { message: string; detail: string } | null
  stoppable: boolean
  busy?: boolean
  macroNotice?: string | null
}>()
const now = ref(Date.now())
const observedStart = ref(now.value)
watchEffect((cleanup) => {
  if (props.journey.state !== 'running') return
  observedStart.value = Date.now()
  now.value = Date.now()
  const timer = setInterval(() => (now.value = Date.now()), 1000)
  cleanup(() => clearInterval(timer))
})
const elapsed = computed(() => {
  const timestamp =
    props.operation?.state === 'running' ? props.operation.createdAt : observedStart.value
  const start = timestamp < 1e12 ? timestamp * 1000 : timestamp
  const s = Math.max(0, Math.floor((now.value - start) / 1000))
  return [...(s >= 3600 ? [Math.floor(s / 3600)] : []), Math.floor(s / 60) % 60, s % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
})
const hint = computed(() => {
  const progress = props.operation?.liveProgress
  if (!progress) return props.tail.trimEnd().split('\n').pop()
  const hpwl = progress.metrics.hpwl
  return hpwl === undefined ? progress.message : `${progress.message} · HPWL ${hpwl}`
})
const emit = defineEmits<{
  check: [mode: 'fast' | 'deep']
  logs: []
  stop: []
  resume: []
  restart: []
  'open-viewer': []
  jump: [jump: import('./diagnosticActions').DiagnosticJump]
  bundle: []
  agent: []
  analysis: []
  fix: [action: FailureAction]
  'inspect-step': [step: string]
  'open-source': [location: NonNullable<FailureDiagnosis['location']>]
}>()
const { w, label } = useWorkbenchI18n()
</script>
<template>
  <article v-if="journey.state === 'running'" class="workbench-banner" role="status">
    <strong class="workbench-banner-text">
      {{ w('running') }}
      {{
        operation?.ongoingSteps?.join(', ') ||
        journey.current?.label ||
        operation?.currentStep ||
        operation?.step
      }}
      · {{ journey.completed }}/{{ journey.total }} {{ elapsed }}
    </strong>
    <progress
      v-if="journey.total"
      :value="journey.completed"
      :max="journey.total"
      :aria-label="w('running')"
    />
    <span v-if="hint" class="workbench-banner-tail font-mono-tech wb-muted" :title="hint">
      {{ hint }}
    </span>
    <div class="workbench-banner-actions">
      <button class="wb-button" @click="emit('logs')">{{ w('logsShort') }}</button>
      <button class="wb-button" :disabled="!stoppable" @click="emit('stop')">
        {{ w('stop') }}
      </button>
    </div>
  </article>
  <article
    v-else-if="
      journey.state === 'awaiting_manual_macros' &&
      diagnosis?.code !== 'macro.manual_placement_required'
    "
    class="workbench-banner wb-macro-gate-banner"
    role="status"
  >
    <strong class="workbench-banner-text wb-warn">
      {{ w('awaiting_manual_macros') }}
    </strong>
    <span class="workbench-banner-tail wb-muted">
      {{
        macroNotice ||
        label(
          'Open Chip Viewer to place macros, then select Save & Resume Flow.',
          '打开 Chip Viewer 摆放宏单元，完成后点击「Save & Resume Flow」继续流程。',
        )
      }}
    </span>
    <div class="workbench-banner-actions">
      <button class="wb-button wb-primary" :disabled="busy" @click="emit('open-viewer')">
        {{ w('viewer') }}
      </button>
      <button class="wb-button" :disabled="busy" @click="emit('resume')">
        {{ w('resume') }}
      </button>
    </div>
  </article>
  <WorkspaceStoppedCard
    v-else-if="isStoppedOperation(operation) || journey.stopped"
    :step="
      operation?.currentStep ||
      operation?.step ||
      journey.stopped?.label ||
      journey.stopped?.id
    "
    :detail="operation?.error?.message"
    @resume="emit('resume')"
    @restart="emit('restart')"
    @logs="emit('logs')"
  />
  <JobFailureCard
    v-else-if="diagnosis"
    :diagnosis="diagnosis"
    @fix="emit('fix', $event)"
    @jump="emit('jump', $event)"
    @bundle="emit('bundle')"
    @agent="emit('agent')"
    @analysis="emit('analysis')"
    @inspect-step="emit('inspect-step', $event)"
    @open-source="emit('open-source', $event)"
  />
  <div
    v-else-if="freshness"
    class="workbench-banner wb-warn"
    role="status"
    :title="freshness.detail"
  >
    <span class="workbench-banner-text">{{ freshness.message }}</span>
  </div>
  <WorkspaceReadinessCard
    v-if="journey.state !== 'running'"
    :result="readiness"
    :busy="checking"
    :diagnosis="diagnosis"
    @check="emit('check', $event)"
    @jump="emit('jump', $event)"
  />
</template>
