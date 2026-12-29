<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { computed, ref, watch } from 'vue'
import { autopilotStatusLabel, type AutopilotStatus } from '@ecos/ai-core/autopilot'
import type { JourneyState } from '@/components/workbench-v2/workspaceJourney'
import { useCopilotStore } from '@/stores/copilotStore'

const props = defineProps<{
  state: JourneyState
  busy: boolean
  layout: boolean
  workspacePath?: string
  stale?: boolean
  activeAutopilot?: { sessionId: string; status: string } | null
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
  '建工程 / 导入 RTL',
  '快速面积 / 时序评估',
  '运行后端 / AI 托管',
  '版图与 Signoff 交付',
]
const action = computed(() => {
  if (props.state === 'failed')
    return { stage: 3, label: ui('检查失败原因'), run: () => emit('inspect') }
  if (props.state === 'awaiting_manual_macros')
    return { stage: 3, label: ui('打开原生版图放置宏'), run: () => emit('inspect') }
  if (props.state === 'running')
    return { stage: 3, label: ui('查看运行进度'), run: () => emit('inspect') }
  if (props.state === 'finished' && !props.stale) {
    if (props.layout && !viewed.value)
      return {
        stage: 4,
        label: ui('打开版图视图'),
        run: () => {
          emit('viewer')
          viewed.value = true
        },
      }
    return {
      stage: 4,
      label: ui('检查并导出 Signoff'),
      run: () => emit('signoff'),
      disabled: props.busy,
    }
  }
  return {
    stage: 3,
    label: ui('运行后端流程'),
    run: () => emit('run'),
    disabled: props.busy,
  }
})
const autopilotLabel = computed(() => {
  if (props.activeAutopilot) return ui('查看 AI 托管中')
  if (props.state === 'running') return ui('交由 AI 接管当前运行')
  return ui('AI 托管流片')
})
const autopilotTitle = computed(() => {
  if (props.activeAutopilot)
    return ui(
      '当前工作区 AI 托管中（{0}），点击查看当前 AI 托管进度',
      ui(autopilotStatusLabel(props.activeAutopilot.status as AutopilotStatus)),
    )
  if (props.state === 'running')
    return ui(
      '当前有手动流程运行中：点击进入 AI 托管页面，可一键接管当前运行，不会中断或重跑',
    )
  return ui('进入 AI 托管页（支持从当前进度续接或全新托管）')
})
</script>
<template>
  <section class="guide wb-row" :aria-label="ui('流片极简')">
    <strong class="guide-heading">{{ ui('流片极简') }}</strong>
    <ol class="wb-row">
      <li
        v-for="(step, i) in stages"
        :key="step"
        :aria-current="action.stage === i + 1 ? 'step' : undefined"
      >
        {{ '①②③④'[i] }} {{ ui(step) }}
      </li>
    </ol>
    <button
      class="wb-button wb-primary"
      :disabled="action.disabled"
      @click="action.run()"
    >
      {{ action.label }}
    </button>
    <button class="wb-button" :title="autopilotTitle" @click="emit('autopilot')">
      {{ autopilotLabel }}
    </button>
    <button
      class="wb-button"
      :disabled="store.switchingMode || !store.status"
      @click="store.setExperienceMode('expert')"
    >
      {{ ui('切到 EDA 专家视图') }}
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
