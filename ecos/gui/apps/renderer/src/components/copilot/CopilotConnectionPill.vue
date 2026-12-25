<script setup lang="ts">
import { ui } from '@/i18n/messages'
const labels = {
  ready: ['已接入可用', '已接入 · 模型可用'],
  pending: ['待验证', '已配置 · 待验证'],
  checking: ['验证中', '正在验证连通性…'],
  failed: ['不可用', '接入异常 / 连接失败'],
  offline: ['离线分析', '纯离线模式'],
  empty: ['未接入', '未接入模型'],
}
defineProps<{ state: keyof typeof labels; compact?: boolean }>()
</script>
<template>
  <span class="connection-pill" :data-state="state" :class="{ compact }">{{
    ui(labels[state][compact ? 0 : 1])
  }}</span>
</template>
<style scoped>
.connection-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.5;
  white-space: nowrap;
  border-radius: 999px;
  color: var(--text-secondary);
  background: color-mix(in srgb, currentColor 10%, transparent);
}
.connection-pill::before {
  content: '';
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
}
[data-state='ready'] {
  color: var(--success-color);
}
[data-state='pending'],
[data-state='empty'] {
  color: var(--warning-color);
}
[data-state='failed'],
.compact[data-state='empty'] {
  color: var(--error-color);
}
[data-state='checking'] {
  color: var(--accent-color);
}
@media (prefers-reduced-motion: no-preference) {
  [data-state='checking']::before {
    animation: pulse 1s ease-in-out infinite alternate;
  }
}
@keyframes pulse {
  to {
    opacity: 0.3;
  }
}
</style>
