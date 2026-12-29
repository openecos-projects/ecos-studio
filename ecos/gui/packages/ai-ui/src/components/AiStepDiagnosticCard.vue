<script setup lang="ts">
import type {
  AiStepDiagnosticData,
  AiActionSuggestion,
  AiRepairFieldSpec,
} from '@ecos/ai-core'
import AiDiagnosticActions from './AiDiagnosticActions.vue'
import AiIcon from './AiIcon.vue'
defineProps<{ diagnostic: AiStepDiagnosticData; busy?: boolean }>()
defineEmits<{
  openFile: [location: NonNullable<AiStepDiagnosticData['sourceLocation']>]
  action: [action: AiActionSuggestion]
  applyRepair: [
    payload: {
      fields: AiRepairFieldSpec[]
      rerunFromStep?: string | null
      preferFork?: boolean
    },
  ]
  askAi: [prompt: string]
}>()
const states = { failed: '失败', blocked: '被阻塞', warning: '警告', succeeded: '已完成' }
const inspections = {
  sources: '设计输入',
  macros: '宏单元',
  power: '供电网络',
  timing: '时序',
  congestion: '布局布线',
  antenna: '天线效应',
  general: '步骤诊断',
}
</script>
<template>
  <section class="ecos-ai card" aria-label="步骤诊断" :aria-busy="busy">
    <header>
      <h3>
        {{ diagnostic.stepLabel }} ·
        {{ inspections[diagnostic.inspectionKind ?? 'general'] }}
      </h3>
      <span role="status">{{ states[diagnostic.state] }}</span>
    </header>
    <p>{{ diagnostic.summary }}</p>
    <aside v-if="diagnostic.inflationCallout">{{ diagnostic.inflationCallout }}</aside>
    <footer v-if="diagnostic.sourceLocation">
      <button
        type="button"
        :disabled="busy"
        @click="$emit('openFile', diagnostic.sourceLocation)"
      >
        <AiIcon name="file" />打开
        <code
          >{{ diagnostic.sourceLocation.path
          }}{{
            diagnostic.sourceLocation.line != null
              ? ':' + diagnostic.sourceLocation.line
              : ''
          }}</code
        >
      </button>
    </footer>
    <AiDiagnosticActions
      :data="diagnostic"
      :busy="busy"
      @ask-ai="
        $emit(
          'askAi',
          '请排查 ' +
            diagnostic.stepLabel +
            '（' +
            diagnostic.stepId +
            '）步骤，解释原因并给出验证建议。',
        )
      "
      @action="$emit('action', $event)"
      @apply-repair="
        $emit('applyRepair', { ...$event, preferFork: diagnostic.preferFork })
      "
    />
  </section>
</template>
<style scoped src="./card.css"></style>
<style scoped>
aside {
  color: var(--ecos-ai-warn);
  border-inline-start: 0.2rem solid var(--ecos-ai-warn);
  padding-inline-start: 0.625rem;
}
</style>
