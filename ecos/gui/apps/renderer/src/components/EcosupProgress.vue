<script setup lang="ts">
import { computed } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from '@/i18n'
import { useEcosupStore } from '@/stores/ecosupStore'
import { formatBytes } from '@/utils/formatBytes'

defineProps<{ compact?: boolean; hideResult?: boolean }>()
const store = useEcosupStore()
const { activeTask: task, lastResult: result } = storeToRefs(store)
const { t } = useI18n()
const percent = computed(() => {
  const active = task.value
  if (active?.phase !== 'downloading' || !active.totalBytes) return undefined
  return Math.min(100, Math.floor((100 * active.downloadedBytes) / active.totalBytes))
})
const stage = computed(() => {
  const active = task.value
  if (!active) return ''
  const label = t(
    (
      {
        resolving:
          active.operation === 'checkUpdates'
            ? 'ecosChecking'
            : active.operation === 'doctor'
              ? 'ecosVerify'
              : 'ecosResolving',
        downloading: 'downloading',
        verifying: 'verifying',
        extracting: 'extracting',
        materializing: 'ecosMaterializing',
        self_check: 'ecosSelfCheck',
        activating: 'ecosActivating',
        binding: 'ecosBinding',
        cancelling: 'ecosCancelling',
      } as const
    )[active.phase],
  )
  return ['downloading', 'verifying', 'extracting'].includes(active.phase) &&
    active.currentComponent
    ? label + ' ' + active.currentComponent
    : label
})
const stats = computed(() => {
  const active = task.value
  if (!active) return ''
  const items = Object.values(active.components)
  const done = items.filter((c) => c.status === 'done' || c.status === 'reused').length
  return [
    items.length && t('ecosItems', { done, total: items.length }),
    active.totalBytes &&
      formatBytes(active.downloadedBytes) + ' / ' + formatBytes(active.totalBytes),
    percent.value !== undefined && active.speedBps && formatBytes(active.speedBps) + '/s',
    active.mirrorId,
  ]
    .filter(Boolean)
    .join(' · ')
})
const failure = computed(
  () => result.value?.outcome === 'failed' || result.value?.outcome === 'needs_recovery',
)
const profileMessages = {
  preserved: 'ecosPreserved',
  replaced: 'ecosChanged',
  restored: 'ecosRestored',
  absent: 'ecosAbsent',
  unknown: 'ecosUnknown',
} as const
const outcome = computed(() => {
  const r = result.value
  if (!r) return ''
  if (r.outcome === 'succeeded') {
    if (r.operation === 'resolve') return ''
    if (r.operation === 'checkUpdates')
      return store.updateInfo?.status === 'up_to_date' ? t('ecosCurrent') : ''
    return t('ecosDone')
  }
  return [
    t(
      r.outcome === 'cancelled'
        ? 'cancelled'
        : r.outcome === 'failed'
          ? 'ecosFailed'
          : 'ecosRecovery',
    ),
    failure.value && r.code,
    failure.value && r.message,
    r.previousActiveState
      ? t(profileMessages[r.previousActiveState])
      : r.previousActivePreserved === true
        ? t('ecosPreserved')
        : r.previousActivePreserved === false
          ? t('ecosChanged')
          : '',
  ]
    .filter(Boolean)
    .join(' ')
})
</script>
<template>
  <div v-if="task" class="progress" :class="{ compact }">
    <div class="progress-heading">
      <strong role="status"
        >{{ stage }}
        <template v-if="percent !== undefined">{{ percent }}%</template></strong
      >
      <button
        type="button"
        :disabled="!task.cancellable"
        @click="store.cancel(task.taskId)"
      >
        {{ t('cancel') }}
      </button>
    </div>
    <div role="progressbar" :aria-label="stage" :aria-valuenow="percent" class="track">
      <span
        :class="{ indeterminate: percent === undefined }"
        :style="{ width: (percent ?? 32) + '%' }"
      ></span>
    </div>
    <div v-if="stats && !compact" class="stats">{{ stats }}</div>
  </div>
  <div
    v-else-if="!hideResult && !store.busy && outcome"
    class="result"
    :role="failure ? 'alert' : 'status'"
  >
    {{ outcome }}
  </div>
</template>
<style scoped>
.progress,
.result {
  width: 100%;
  min-width: 0;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
  line-height: 1.5;
}
.progress-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
button {
  border-radius: 6px;
  border: 1px solid var(--border-color);
  padding: 3px 9px;
  background: var(--bg-primary);
  color: inherit;
  cursor: pointer;
}
button:disabled {
  opacity: 0.55;
  cursor: default;
}
.track {
  height: 6px;
  overflow: hidden;
  border-radius: 6px;
  background: var(--bg-tertiary);
  margin-block: 6px;
}
.track span {
  display: block;
  height: 100%;
  background: var(--accent-color);
  border-radius: inherit;
  transition: width 0.25s ease;
}
.compact .track {
  height: 4px;
}
.indeterminate {
  animation: slide 1.3s ease-in-out infinite alternate;
}
@keyframes slide {
  to {
    transform: translateX(212%);
  }
}
@media (prefers-reduced-motion: reduce) {
  .indeterminate {
    animation: none;
  }
  .track span {
    transition: none;
  }
}
.stats {
  color: var(--text-secondary);
}
[role='alert'] {
  color: var(--danger-color);
}
</style>
