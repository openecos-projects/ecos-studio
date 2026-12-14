<script setup lang="ts">
import './analysisTheme.css'
import type { AnalysisKpi } from './analysisTypes'
defineProps<{ items: AnalysisKpi[]; interactive?: boolean; selected?: number }>()
const emit = defineEmits<{ select: [index: number] }>()
</script>
<template>
  <div
    class="ea-strip"
    :class="{ 'ea-six': items.length === 6 }"
    :style="{ '--ea-columns': items.length }"
  >
    <component
      v-for="(item, i) in items"
      :key="i"
      :is="interactive ? 'button' : 'div'"
      :type="interactive ? 'button' : undefined"
      class="ea-kpi"
      :data-tone="item.tone"
      :aria-pressed="selected == null ? undefined : selected === i"
      @click="interactive && emit('select', i)"
    >
      <span class="ea-muted">{{ item.label }}</span>
      <strong v-if="item.value">{{ item.value }}</strong>
      <span v-if="item.dots" class="ea-row"
        ><span
          v-for="dot in item.dots"
          :key="dot.label"
          class="ea-dot"
          :data-tone="dot.tone"
          >{{ dot.label }}</span
        ></span
      >
      <span class="ea-muted" v-if="item.detail">{{ item.detail }}</span>
    </component>
  </div>
</template>
