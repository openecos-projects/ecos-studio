<script setup lang="ts">
import { runtimeText, ui } from '@/i18n/messages'

import type { PpaPreflightResult } from '@ecos-studio/shared'
import PpaSummaryView from '@/views/area/PpaSummaryView.vue'
const enabled = defineModel<boolean>({ required: true })
defineProps<{ busy: boolean; result?: PpaPreflightResult; goal?: number }>()
</script>
<template>
  <section class="ai-note" :aria-label="ui('签核前快速评估')">
    <label
      ><input type="checkbox" v-model="enabled" :disabled="busy" />
      {{ ui('体检时运行快速 PPA 估算（可选，仅作参考）') }}</label
    >
    <template v-if="enabled">
      <p v-if="result?.error" role="alert">
        {{ runtimeText(result.error) }} {{ ui('可继续原流程。') }}
      </p>
      <PpaSummaryView v-if="result?.estimate" :estimate="result.estimate" />
      <p v-if="goal && result?.estimate?.target && goal !== result.estimate.target">
        {{ ui('目标已变更，请重新体检。') }}
      </p>
    </template>
  </section>
</template>
