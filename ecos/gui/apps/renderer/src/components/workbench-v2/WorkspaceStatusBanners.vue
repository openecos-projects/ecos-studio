<script setup lang="ts">
import { ref, computed, watchEffect } from 'vue'
import type { EccRuntimeOperation } from '@ecos-studio/shared'
import type { SpecActionKind } from '@/components/project-hub/specContract'
import type { WorkbenchSpecScorecard } from './workbenchSpecScorecard'
import { isStoppedOperation, type buildWorkspaceJourney } from './workspaceJourney'
import type { FailureAction, FailureDiagnosis } from './failureDiagnosis'
import WorkspaceStoppedCard from './WorkspaceStoppedCard.vue'
import JobFailureCard from './JobFailureCard.vue'
import { useWorkbenchI18n } from './workbenchV2I18n'
const props = defineProps<{
  journey: ReturnType<typeof buildWorkspaceJourney>
  operation?: EccRuntimeOperation
  tail: string
  diagnosis?: FailureDiagnosis
  freshness?: { message: string; detail: string } | null
  stoppable: boolean
  viewerAvailable: boolean
  score?: WorkbenchSpecScorecard
  isBaseline?: boolean
  canSetBaseline?: boolean
  settingBaseline?: boolean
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
  logs: []
  stop: []
  viewer: []
  signoff: []
  resume: []
  restart: []
  fix: [action: FailureAction]
  'open-source': [location: NonNullable<FailureDiagnosis['location']>]
  'set-baseline': []
  'fix-gap': [action: SpecActionKind]
}>()
const { w, passedTargetsLabel } = useWorkbenchI18n()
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
  <article
    v-else-if="operation?.state === 'succeeded'"
    class="workbench-banner"
    role="status"
  >
    <strong class="wb-good">{{ w('finished') }}</strong>
    <span v-if="score?.overall === 'pass'" class="wb-pill wb-good">
      {{ passedTargetsLabel(score.passed, score.total) }}
    </span>
    <span
      v-else-if="score?.overall === 'gap' && score.topGap"
      class="wb-pill wb-warn workbench-banner-text"
    >
      {{ w('specGap') }}: {{ w(score.topGap.label) }} {{ score.topGap.delta }}
    </span>
    <div class="workbench-banner-actions">
      <button
        v-if="score?.overall === 'pass' && canSetBaseline && !isBaseline"
        class="wb-button wb-primary"
        :disabled="settingBaseline"
        @click="emit('set-baseline')"
      >
        {{ w('setBaseline') }}
      </button>
      <button
        v-else-if="score?.overall === 'gap' && score.topGap"
        class="wb-button wb-primary"
        :title="w(score.topGap.actionLabel)"
        @click="emit('fix-gap', score.topGap.action)"
      >
        {{ w('fixGap') }}
      </button>
      <button v-if="viewerAvailable" class="wb-button" @click="emit('viewer')">
        {{ w('viewer') }}
      </button>
      <button class="wb-button" @click="emit('signoff')">{{ w('goToSignoff') }}</button>
    </div>
  </article>
</template>
