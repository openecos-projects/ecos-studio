<script setup lang="ts">
import { computed } from 'vue'
import {
  buildAutopilotDecisionCopilotPrompt,
  type AutopilotPendingDecision,
  type AutopilotStatus,
} from '@ecos/ai-core'
const props = defineProps<{
  decision?: AutopilotPendingDecision | null
  status?: AutopilotStatus
  busy?: boolean
  sessionSummary?: string
}>()
defineEmits<{
  choose: [optionId: string]
  askAi: [prompt: string]
  provideCredentials: []
  fallbackOffline: []
}>()
const credentials = computed(
  () =>
    props.status === 'awaiting_credentials' ||
    props.decision?.kind === 'credentials_needed',
)
</script>
<template>
  <section v-if="credentials || decision" class="ecos-ai card" aria-label="托管决策">
    <template v-if="credentials">
      <header>
        <h3>等待模型凭据</h3>
        <span class="pill">已暂停</span>
      </header>
      <p>
        重启后，会话中临时保存的模型密钥已失效。可以在模型设置中重新提供凭据，或使用离线规则继续。请勿在聊天中粘贴密钥。
      </p>
      <footer>
        <button
          type="button"
          class="primary"
          :disabled="busy"
          @click="$emit('provideCredentials')"
        >
          重新提供凭据
        </button>
        <button type="button" :disabled="busy" @click="$emit('fallbackOffline')">
          切换离线模式
        </button>
      </footer>
    </template>
    <template v-else-if="decision">
      <header>
        <h3>{{ decision.title }}</h3>
        <button
          class="primary"
          type="button"
          :disabled="busy"
          @click="
            $emit('askAi', buildAutopilotDecisionCopilotPrompt(decision, sessionSummary))
          "
        >
          问问 AI 怎么选
        </button>
      </header>
      <p>{{ decision.summary }}</p>
      <small>{{ decision.reason }}</small>
      <div v-if="decision.failedStep || decision.diagnosticExcerpt?.length" class="inset">
        <strong v-if="decision.failedStep">失败步骤 · {{ decision.failedStep }}</strong>
        <pre v-if="decision.diagnosticExcerpt?.length">{{
          decision.diagnosticExcerpt.join('\n')
        }}</pre>
      </div>
      <article
        v-for="option in decision.options"
        :key="option.id"
        class="inset"
        :class="{ recommended: option.id === decision.recommendedOptionId }"
      >
        <div class="row">
          <strong>{{ option.label }}</strong
          ><span
            v-if="option.id === decision.recommendedOptionId"
            class="pill"
            data-state="pass"
            >AI 推荐</span
          >
          <span v-if="option.proposedFrequencyMhz != null" class="pill"
            >{{ option.proposedFrequencyMhz }} MHz</span
          >
        </div>
        <p>{{ option.description }}</p>
        <details v-for="patch in option.rtlPatches" :key="patch.path" open>
          <summary>RTL 差异 · {{ patch.path }}</summary>
          <p>{{ patch.rationale }}</p>
          <small :data-state="patch.fastcheckPassed ? 'pass' : 'fail'"
            >{{ patch.fastcheckPassed ? '预检通过' : '预检未通过' }} ·
            {{ patch.fastcheckSummary }}</small
          >
          <pre>{{ patch.unifiedDiff }}</pre>
        </details>
        <button
          type="button"
          :class="{ primary: option.id === decision.recommendedOptionId }"
          :disabled="busy"
          @click="$emit('choose', option.id)"
        >
          {{ option.label }}
        </button>
      </article>
    </template>
  </section>
</template>
<style scoped src="./card.css"></style>
<style scoped src="./status.css"></style>
<style scoped src="./monitor.css"></style>
<style scoped>
.recommended {
  border-inline-start: 3px solid var(--ecos-ai-success);
}
article button {
  justify-self: start;
}
details pre {
  padding: 0.65rem;
  background: var(--ecos-ai-surface);
  border-radius: var(--ecos-ai-radius);
}
</style>
