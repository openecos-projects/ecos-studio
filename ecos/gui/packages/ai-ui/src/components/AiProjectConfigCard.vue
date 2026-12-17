<script setup lang="ts">
import type { AiProjectConfigProposalCardData } from '@ecos/ai-core'
import AiIcon from './AiIcon.vue'
defineProps<{ proposal: AiProjectConfigProposalCardData; busy?: boolean }>()
defineEmits<{ confirm: [id: string]; dismiss: [id: string] }>()
const states = {
  pending: '待确认',
  applying: '应用中',
  applied: '已应用',
  dismissed: '已忽略',
  error: '应用失败',
}
</script>
<template>
  <section
    class="ecos-ai card"
    aria-label="项目配置建议"
    :aria-busy="busy || proposal.status === 'applying'"
  >
    <header>
      <h3>项目配置建议</h3>
      <span role="status">{{ states[proposal.status] }}</span>
    </header>
    <p>{{ proposal.summary }}</p>
    <dl>
      <template v-if="proposal.topModule"
        ><dt>顶层模块</dt>
        <dd>
          <code>{{ proposal.topModule }}</code>
        </dd></template
      >
      <template v-if="proposal.noClock || proposal.clockPort"
        ><dt>时钟</dt>
        <dd>{{ proposal.noClock ? '无时钟' : proposal.clockPort }}</dd></template
      >
      <template v-if="!proposal.noClock && proposal.frequencyMhz != null"
        ><dt>目标频率</dt>
        <dd>{{ proposal.frequencyMhz }} MHz</dd></template
      >
      <template v-if="proposal.mpcContract"
        ><dt>MPC 接口</dt>
        <dd>{{ proposal.mpcContract }}</dd></template
      >
      <template v-if="proposal.fileCount != null"
        ><dt>源文件</dt>
        <dd>{{ proposal.fileCount }}</dd></template
      >
      <template v-for="change in proposal.changes" :key="change.key">
        <dt>
          <code>{{ change.key }}</code>
        </dt>
        <dd>
          {{ change.before ?? '未设置' }} → <strong>{{ change.after }}</strong>
        </dd>
      </template>
    </dl>
    <p v-if="proposal.error" role="alert">{{ proposal.error }}</p>
    <footer v-if="proposal.status === 'pending' || proposal.status === 'error'">
      <button
        class="primary"
        type="button"
        :disabled="busy"
        @click="$emit('confirm', proposal.id)"
      >
        <AiIcon name="shield" />确认配置
      </button>
      <button type="button" :disabled="busy" @click="$emit('dismiss', proposal.id)">
        忽略
      </button>
    </footer>
  </section>
</template>
<style scoped src="./card.css"></style>
