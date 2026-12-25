<template>
  <div v-if="coverageLabels.length || noClock" class="result-badges">
    <span v-for="label in coverageLabels" :key="label" class="coverage">{{ label }}</span>
    <span v-if="noClock" title="no_clock">{{ ui('无时钟') }}</span>
  </div>
</template>

<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { computed } from 'vue'
import { frontendCoverageLabels } from '@/utils/frontendDesignPresentation'
import type { FrontendCoverage } from '@/utils/frontendQor'

const props = defineProps<{ coverage: FrontendCoverage; noClock: boolean }>()
const coverageLabels = computed(() => frontendCoverageLabels(props.coverage))
</script>

<style scoped>
.result-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.result-badges span {
  border: 1px solid var(--border-color);
  border-radius: 4px;
  padding: 3px 7px;
  color: var(--text-secondary);
  background: var(--bg-secondary);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.result-badges .coverage {
  color: var(--accent-color);
}
</style>
