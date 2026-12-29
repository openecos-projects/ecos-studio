<script setup lang="ts">
import type { AiTuningLaunchProposalCardData } from '@ecos/ai-core'
import AiIcon from './AiIcon.vue'
defineProps<{ proposal: AiTuningLaunchProposalCardData; busy?: boolean }>()
defineEmits<{
  confirm: [id: string]
  dismiss: [id: string]
  openSession: [sessionId: string]
}>()
const states = {
  pending: '待确认',
  launching: '启动中',
  launched: '已启动',
  dismissed: '已忽略',
  error: '启动失败',
}
</script>
<template>
  <section
    class="ecos-ai card"
    aria-label="自动调优"
    :aria-busy="busy || proposal.status === 'launching'"
  >
    <header>
      <h3>自动调优 · {{ proposal.goalLabel }}</h3>
      <span role="status">{{ states[proposal.status] }}</span>
    </header>
    <p v-if="proposal.targetSummary">{{ proposal.targetSummary }}</p>
    <dl>
      <template v-if="proposal.searchMode"
        ><dt>搜索模式</dt>
        <dd>{{ proposal.searchMode }}</dd></template
      >
      <template v-if="proposal.maxRounds != null"
        ><dt>轮次上限</dt>
        <dd>{{ proposal.maxRounds }}</dd></template
      >
      <template v-if="proposal.maxCandidates != null"
        ><dt>候选上限</dt>
        <dd>{{ proposal.maxCandidates }}</dd></template
      >
    </dl>
    <ul v-if="proposal.sets?.length">
      <li v-for="setting in proposal.sets" :key="setting">
        <code>{{ setting }}</code>
      </li>
    </ul>
    <p v-if="proposal.rationale">{{ proposal.rationale }}</p>
    <p v-if="proposal.error" role="alert">{{ proposal.error }}</p>
    <footer v-if="proposal.status === 'pending' || proposal.status === 'error'">
      <button
        class="primary"
        type="button"
        :disabled="busy"
        @click="$emit('confirm', proposal.id)"
      >
        <AiIcon name="shield" />确认启动
      </button>
      <button type="button" :disabled="busy" @click="$emit('dismiss', proposal.id)">
        忽略
      </button>
    </footer>
    <footer v-else-if="proposal.status === 'launched' && proposal.sessionId">
      <button
        type="button"
        :disabled="busy"
        @click="$emit('openSession', proposal.sessionId)"
      >
        查看调优会话<AiIcon name="arrow" />
      </button>
    </footer>
  </section>
</template>
<style scoped src="./card.css"></style>
