<script setup lang="ts">
import type { EccRuntimeOperation } from '@ecos-studio/shared'
import type { SpecActionKind } from '@/components/project-hub/specContract'
import type { WorkbenchSpecScorecard } from './workbenchSpecScorecard'
import type { buildWorkspaceJourney } from './workspaceJourney'
import type { FailureAction, FailureDiagnosis } from './failureDiagnosis'
import type { TelemetryItem } from './WorkspaceWorkbenchHeader.vue'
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
  items: TelemetryItem[]
  score?: WorkbenchSpecScorecard
  isBaseline?: boolean
  canSetBaseline?: boolean
  settingBaseline?: boolean
}>()
const emit = defineEmits<{
  logs: []
  stop: []
  viewer: []
  analysis: []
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
  <article
    v-if="journey.state === 'running'"
    class="tech-card wb-card wb-stack"
    role="status"
  >
    <div class="wb-row">
      <strong>{{ w('running') }}</strong>
      <span>{{ journey.current?.label ?? operation?.currentStep }}</span>
      <span class="wb-pill tabular-nums"
        >{{ journey.completed }}/{{ journey.total }}</span
      >
      <button class="wb-button" @click="emit('logs')">{{ w('openLogs') }}</button>
      <button class="wb-button" :disabled="!stoppable" @click="emit('stop')">
        {{ w('stop') }}
      </button>
    </div>
    <pre v-if="tail" class="wb-log font-mono-tech live-tail">{{ tail }}</pre>
  </article>
  <WorkspaceStoppedCard
    v-else-if="
      operation &&
      (operation.state === 'cancelled' ||
        operation.state === 'interrupted' ||
        /interrupt|recover/.test(operation.error?.code ?? ''))
    "
    :step="operation.currentStep || operation.step"
    :detail="operation.error?.message"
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
    class="tech-card wb-card wb-warn"
    role="status"
    :title="freshness.detail"
  >
    {{ freshness.message }}
  </div>
  <article
    v-else-if="journey.state === 'finished' || operation?.state === 'succeeded'"
    class="tech-card wb-card wb-stack"
    role="status"
  >
    <div class="wb-row">
      <strong class="wb-good">{{ w('finished') }}</strong>
      <span v-if="score?.overall === 'pass'" class="wb-pill wb-good">
        {{ passedTargetsLabel(score.passed, score.total) }}
      </span>
      <span v-else-if="score?.overall === 'gap' && score.topGap" class="wb-pill wb-warn">
        {{ w('specGap') }}: {{ w(score.topGap.label) }} {{ score.topGap.delta }}
      </span>
      <span v-if="operation?.state === 'succeeded'" class="wb-pill tabular-nums"
        >{{ w('duration') }}
        {{ Math.max(0, (operation.updatedAt - operation.createdAt) / 1000).toFixed(1) }}
        s</span
      >
      <span
        v-for="item in items.filter(({ id }) =>
          ['qor', 'setup', 'verification'].includes(id),
        )"
        :key="item.id"
        class="wb-pill font-mono-tech"
        >{{ item.value }}</span
      >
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
        @click="emit('fix-gap', score.topGap.action)"
      >
        {{ w('fix') }} {{ w(score.topGap.actionLabel) }}
      </button>
      <button class="wb-button" @click="emit('analysis')">{{ w('analysis') }}</button>
      <button class="wb-button" :disabled="!viewerAvailable" @click="emit('viewer')">
        {{ w('viewer') }}
      </button>
      <button class="wb-button" @click="emit('signoff')">{{ w('goToSignoff') }}</button>
    </div>
  </article>
</template>
<style scoped>
.live-tail {
  max-height: 64px;
  margin: 0;
}
</style>
