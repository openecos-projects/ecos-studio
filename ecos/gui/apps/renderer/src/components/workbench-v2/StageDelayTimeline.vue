<script setup lang="ts">
import LayoutInspectButton from '@/components/LayoutInspectButton.vue'
import { stageInstance } from '../layoutProbe'
import { formatSlack } from '../step-insights/timingFormat'
import { computed } from 'vue'
import type { StaCriticalPath } from '@/components/flow-insights/flowInsightsData'
import { buildStageDelaySegments } from './engineeringAnalysisModels'
import { useWorkbenchI18n } from './workbenchV2I18n'
const props = defineProps<{
  path: StaCriticalPath | null
  canLocate: boolean
  workspacePath?: string
}>()
const emit = defineEmits<{ locate: [path: StaCriticalPath] }>()
const { w, label } = useWorkbenchI18n()
const segments = computed(() => buildStageDelaySegments(props.path))
</script>
<template>
  <section v-if="path" class="tech-card wb-card wb-stack">
    <div class="wb-row">
      <h3>{{ label('Critical Path Stage Delays', '关键路径各级延迟') }}</h3>
      <span class="wb-pill font-mono-tech"
        >{{ path.corner }} · {{ formatSlack(path.slackNs) }} ns</span
      >
      <button class="wb-button" :disabled="!canLocate" @click="emit('locate', path)">
        {{ w('locate') }}
      </button>
    </div>
    <ol v-if="segments.length" class="delay-list tabular-nums">
      <li v-for="stage in segments" :key="stage.index">
        <LayoutInspectButton
          v-if="workspacePath && stageInstance(path.stages[stage.index].pin)"
          :workspace-path="workspacePath"
          step="sta"
          kind="instance"
          :name="stageInstance(path.stages[stage.index].pin)"
          >{{ stage.label }}</LayoutInspectButton
        >
        <span v-else class="font-mono-tech" :title="stage.label">{{ stage.label }}</span>
        <span class="bar" :data-kind="stage.kind"
          ><span :style="{ width: `${stage.percent}%` }"
        /></span>
        <span
          >{{ w(stage.kind) }} · {{ Number(stage.delayNs.toPrecision(4)) }} ns ·
          {{ stage.percent.toFixed(1) }}%</span
        >
      </li>
    </ol>
    <p v-else class="wb-muted">{{ w('empty') }}</p>
  </section>
</template>
<style scoped>
.delay-list {
  list-style: none;
  max-height: 230px;
  overflow: auto;
  padding: 0;
}
.delay-list li {
  display: grid;
  grid-template-columns: minmax(100px, 1fr) minmax(60px, 1fr) auto;
  gap: 8px;
  align-items: center;
  font-size: 11px;
}
.delay-list li > span:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bar {
  background: var(--bg-tertiary);
  display: block;
  height: 7px;
}
.bar > span {
  display: block;
  height: 100%;
  background: var(--accent-color);
}
.bar[data-kind='net'] > span {
  background: var(--warning-color);
}
</style>

<style scoped>
.delay-list li {
  position: relative;
}
.delay-list li :deep(button::after) {
  content: '';
  position: absolute;
  inset: 0;
  cursor: pointer;
}
</style>
