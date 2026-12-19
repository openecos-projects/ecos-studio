<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { JourneyState } from '@/components/workbench-v2/workspaceJourney'
import { useCopilotStore } from '@/stores/copilotStore'

const props = defineProps<{
  state: JourneyState
  busy: boolean
  layout: boolean
  workspacePath?: string
  stale?: boolean
}>()
const emit = defineEmits<{
  autopilot: []
  run: []
  inspect: []
  viewer: []
  signoff: []
}>()
const store = useCopilotStore()
const viewed = ref(false)
watch(
  () => [props.workspacePath, props.state],
  () => {
    viewed.value = false
  },
)
const stages = [
  '选模板 / 建工程',
  '仿真 + 10 秒快速面积 / 时序体检',
  '一键 Signoff',
  '版图与交付',
]
const action = computed(() => {
  if (props.state === 'failed')
    return { stage: 3, label: '检查失败原因', run: () => emit('inspect') }
  if (props.state === 'awaiting_manual_macros')
    return { stage: 3, label: '打开原生版图放置宏', run: () => emit('inspect') }
  if (props.state === 'running')
    return { stage: 3, label: '查看运行进度', run: () => emit('inspect') }
  if (props.state === 'finished' && !props.stale) {
    if (props.layout && !viewed.value)
      return {
        stage: 4,
        label: '打开 Native Chip Viewer',
        run: () => {
          emit('viewer')
          viewed.value = true
        },
      }
    return {
      stage: 4,
      label: '检查并导出 Signoff',
      run: () => emit('signoff'),
      disabled: props.busy,
    }
  }
  return { stage: 2, label: '运行后端流程', run: () => emit('run'), disabled: props.busy }
})
</script>
<template>
  <section class="guide wb-row" aria-label="流片极简">
    <strong class="guide-heading">流片极简</strong>
    <ol class="wb-row">
      <li
        v-for="(step, i) in stages"
        :key="step"
        :aria-current="action.stage === i + 1 ? 'step' : undefined"
      >
        {{ '①②③④'[i] }} {{ step }}
      </li>
    </ol>
    <button
      class="wb-button wb-primary"
      :disabled="action.disabled"
      @click="action.run()"
    >
      {{ action.label }}
    </button>
    <button class="wb-button" @click="emit('autopilot')">AI Autopilot 托管流片</button>
    <button
      class="wb-button"
      :disabled="store.switchingMode || !store.status"
      @click="store.setExperienceMode('expert')"
    >
      切到 EDA 专家视图
    </button>
  </section>
</template>
<style scoped>
.guide {
  flex: none;
  padding: 4px 8px;
  background: var(--bg-secondary);
  border-radius: 7px;
  margin-top: 3px;
  font-size: 12px;
}
ol {
  margin: 0;
  flex: 1;
  flex-wrap: wrap;
  min-width: 270px;
  color: var(--text-secondary);
  list-style: none;
  padding: 0;
}
li[aria-current] {
  color: var(--accent-ink);
  font-weight: 650;
}
li + li::before {
  content: '→';
  margin-inline-end: 7px;
  color: var(--text-secondary);
}
@media (max-width: 1100px) {
  .guide-heading {
    display: none;
  }
  .guide,
  .guide ol {
    gap: 4px;
  }
  .guide .wb-button {
    padding-inline: 6px;
  }
  li + li::before {
    margin-inline-end: 4px;
  }
}
</style>
