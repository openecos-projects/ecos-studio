<script setup lang="ts">
import { computed, ref, onUnmounted } from 'vue'
import type { EccRuntimeOperation } from '@ecos-studio/shared'
import type { buildWorkspaceJourney } from './workspaceJourney'
import { useWorkbenchI18n } from './workbenchV2I18n'
const props = defineProps<{
  journey: ReturnType<typeof buildWorkspaceJourney>
  operation?: EccRuntimeOperation
  tail?: string
}>()
const { w } = useWorkbenchI18n()
const now = ref(Date.now())
const observedStart = now.value
const timer = setInterval(() => (now.value = Date.now()), 1000)
onUnmounted(() => clearInterval(timer))
const liveOperation = computed(() =>
  props.operation && ['running', 'queued'].includes(props.operation.state)
    ? props.operation
    : undefined,
)
const elapsed = computed(() => {
  const timestamp =
    liveOperation.value?.state === 'running'
      ? liveOperation.value.createdAt
      : observedStart
  const start = timestamp < 1e12 ? timestamp * 1000 : timestamp
  const seconds = Math.max(0, Math.floor((now.value - start) / 1000))
  return [
    ...(seconds >= 3600 ? [Math.floor(seconds / 3600)] : []),
    Math.floor(seconds / 60) % 60,
    seconds % 60,
  ]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
})
const hint = computed(() => {
  const progress = liveOperation.value?.liveProgress
  if (!progress) return props.tail?.trimEnd().split('\n').pop()
  const hpwl = progress.metrics.hpwl
  return hpwl === undefined ? progress.message : `${progress.message} · HPWL ${hpwl}`
})
const step = computed(
  () =>
    liveOperation.value?.ongoingSteps?.join(', ') ||
    props.journey.current?.label ||
    liveOperation.value?.currentStep ||
    liveOperation.value?.step ||
    props.journey.current?.id,
)
</script>
<template>
  <span
    class="run-progress tabular-nums"
    role="status"
    :title="[step, hint].filter(Boolean).join(' · ')"
  >
    <strong>{{ w('running') }} {{ step }}</strong>
    · {{ journey.completed }}/{{ journey.total }} {{ elapsed }}
    <progress
      v-if="journey.total"
      :value="journey.completed"
      :max="journey.total"
      :aria-label="w('running')"
    />
  </span>
</template>
<style scoped>
.run-progress {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  white-space: nowrap;
  font-size: 12px;
}
strong {
  overflow: hidden;
  text-overflow: ellipsis;
}
progress {
  flex: 0 1 56px;
  min-width: 0;
  height: 6px;
  accent-color: var(--accent-color);
}
</style>
