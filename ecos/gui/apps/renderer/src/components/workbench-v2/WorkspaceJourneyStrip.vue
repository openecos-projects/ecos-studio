<script setup lang="ts">
import type { buildWorkspaceJourney } from './workspaceJourney'
import { useWorkbenchI18n } from './workbenchV2I18n'
defineProps<{ journey: ReturnType<typeof buildWorkspaceJourney>; busy: boolean }>()
const emit = defineEmits<{ run: []; layout: []; logs: []; analysis: [] }>()
const { w } = useWorkbenchI18n()
</script>

<template>
  <div class="wb-stack">
    <ol class="journey font-mono-tech" :aria-label="w('flow')">
      <li
        v-for="stage in journey.stages"
        :key="stage.id"
        :data-state="stage.state"
        :aria-current="stage.state === 'active' ? 'step' : undefined"
      >
        <i
          :class="
            stage.state === 'complete' ? 'ri-checkbox-circle-fill' : 'ri-circle-line'
          "
          aria-hidden="true"
        />
        {{ w(stage.id) }}
      </li>
    </ol>
    <div class="wb-row">
      <span class="wb-muted">{{ w(journey.state) }}</span>
      <button
        v-if="journey.state === 'awaiting_manual_macros'"
        class="wb-button"
        @click="emit('layout')"
      >
        {{ w('editMacros') }}
      </button>
      <button
        v-else-if="journey.state === 'failed' || journey.state === 'running'"
        class="wb-button"
        @click="emit('logs')"
      >
        {{ w('openLogs') }}
      </button>
      <button
        v-else-if="journey.state === 'finished'"
        class="wb-button"
        @click="emit('analysis')"
      >
        {{ w('analysis') }}
      </button>
      <button v-else class="wb-button" :disabled="busy" @click="emit('run')">
        {{ w('preflight') }}
      </button>
    </div>
  </div>
</template>
<style scoped>
.journey {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(124px, 1fr));
  gap: 4px;
  padding: 0;
  margin: 0;
  list-style: none;
  font-size: 11px;
}
.journey li {
  padding: 6px;
  border-block-start: 2px solid var(--border-strong);
  color: var(--text-secondary);
}
.journey li[data-state='active'] {
  border-color: var(--accent-color);
  color: var(--accent-color);
}
.journey li[data-state='complete'] {
  border-color: var(--success-color);
  color: var(--success-color);
}
</style>
