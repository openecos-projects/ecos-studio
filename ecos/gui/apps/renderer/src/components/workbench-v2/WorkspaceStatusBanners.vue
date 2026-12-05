<script setup lang="ts">
import type { EccRuntimeOperation } from '@ecos-studio/shared'
import type { SpecActionKind } from '@/components/project-hub/specContract'
import type { WorkbenchSpecScorecard } from './workbenchSpecScorecard'
import { isStoppedOperation, type buildWorkspaceJourney } from './workspaceJourney'
import type { FailureAction, FailureDiagnosis } from './failureDiagnosis'
import WorkspaceStoppedCard from './WorkspaceStoppedCard.vue'
import JobFailureCard from './JobFailureCard.vue'
import { useWorkbenchI18n } from './workbenchV2I18n'
defineProps<{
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
      {{ journey.current?.label || operation?.currentStep || operation?.step }} ·
      {{ journey.completed }}/{{ journey.total }}
    </strong>
    <progress
      v-if="journey.total"
      :value="journey.completed"
      :max="journey.total"
      :aria-label="w('running')"
    />
    <span v-if="tail" class="workbench-banner-tail font-mono-tech wb-muted" :title="tail">
      {{ tail.trimEnd().split('\n').pop() }}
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
