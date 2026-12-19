<script setup lang="ts">
import type { PpaPreflightResult } from '@ecos-studio/shared'
import PpaSummaryView from '@/views/area/PpaSummaryView.vue'
const enabled = defineModel<boolean>({ required: true })
defineProps<{ busy: boolean; result?: PpaPreflightResult; goal?: number }>()
</script>
<template>
  <section class="ai-note" aria-label="签核前快速评估">
    <label
      ><input type="checkbox" v-model="enabled" :disabled="busy" /> 体检时运行 10 秒快速
      PPA 评估 · 仅检查设计 RTL</label
    >
    <template v-if="enabled">
      <p v-if="result?.error" role="alert">{{ result.error }} 可继续原流程。</p>
      <PpaSummaryView v-if="result?.estimate" :estimate="result.estimate" />
      <p v-if="goal && result?.estimate?.target && goal !== result.estimate.target">
        目标已变更，请重新体检。
      </p>
    </template>
  </section>
</template>
