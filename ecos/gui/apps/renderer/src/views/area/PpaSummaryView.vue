<script setup lang="ts">
import { ui } from '@/i18n/messages'

import type { PpaSummary } from '@ecos-studio/shared'
defineProps<{ estimate: PpaSummary }>()
const format = (n?: number | null, digits = 2) => (n == null ? '—' : n.toFixed(digits))
</script>
<template>
  <section class="summary" aria-live="polite">
    <strong>{{ ui('Post-Synth STA · 零线负载 (zero-wireload) · 非物理签核') }}</strong>
    <span v-if="estimate.projection">{{ ui('固定网表推演 · 需重新综合验证') }}</span>
    <div class="metrics">
      <span
        >WNS <b>{{ format(estimate.wns, 3) }} ns</b></span
      >
      <span
        >{{ ui('Post-Synth Fmax') }} <b>{{ format(estimate.fmax) }} MHz</b></span
      >
      <span
        >{{ ui('映射标准单元') }} <b>{{ format(estimate.mapped) }} µm²</b></span
      >
      <span
        >{{ ui('推荐 Die') }} <b>{{ format(estimate.die) }} µm²</b></span
      >
    </div>
    <span v-if="estimate.expected != null"
      >{{ ui('Post-Route Fmax 参考区间') }} {{ format(estimate.low) }}–{{
        format(estimate.high)
      }}
      {{ ui('MHz · 预期') }} {{ format(estimate.expected) }} MHz</span
    >
    <span v-if="estimate.path"
      >{{ ui('最差关键路径') }}
      <code>{{ estimate.path.startpoint }} → {{ estimate.path.endpoint }}</code> ·
      {{ estimate.path.levels }} {{ ui('级逻辑') }}</span
    >
    <span v-if="estimate.scope">{{ ui('仅 reg2reg ·') }} {{ estimate.scope }}</span>
    <strong v-for="hint in estimate.hints" :key="hint">{{ hint }}</strong>
    <details>
      <summary>{{ ui('评估条件与路径详情') }}</summary>
      {{ estimate.profile }} {{ ui('· 目标') }} {{ format(estimate.target) }}
      {{ ui('MHz · Setup TNS') }} {{ format(estimate.tns, 3) }} ns ·
      {{ estimate.path?.hint ?? estimate.status }}
    </details>
  </section>
</template>
<style scoped>
.summary {
  display: grid;
  gap: 6px;
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 135px), 1fr));
  gap: 6px;
}
.metrics span {
  border-inline-start: 3px solid var(--accent-color);
  padding: 4px 9px;
  background: var(--bg-primary);
  color: var(--text-secondary);
}
.metrics b {
  display: block;
  color: var(--text-primary);
  font-size: 14px;
  font-variant-numeric: tabular-nums;
}
strong {
  color: var(--accent-ink);
}
summary {
  cursor: pointer;
  color: var(--text-secondary);
}
</style>
