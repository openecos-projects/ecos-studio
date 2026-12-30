<script setup lang="ts">
import { computed } from 'vue'
import type { AutopilotDeliverySummary } from '@ecos/ai-core'
import { metric } from './metric'
const props = defineProps<{ delivery: AutopilotDeliverySummary; busy?: boolean }>()
defineEmits<{
  exportSignoff: [workspaceId: string]
  openLayout: [workspaceId: string]
  openSignoff: [workspaceId: string]
}>()
const gateNames = {
  syntax: '语法检查',
  lec: 'LEC',
  timing: '时序',
  drc: 'DRC',
  lvs: 'LVS',
  emir: 'EMIR',
}
const statusNames = { pass: '通过', warn: '需复核', fail: '未通过', na: '不适用' }
const gates = computed(() =>
  Object.entries(gateNames).map(
    ([id, label]) =>
      props.delivery.gates.find((g) => g.id === id) ?? {
        id,
        label,
        status: null,
        detail: '',
      },
  ),
)
const metrics = computed(() => {
  const m = props.delivery.metrics
  return [
    ['主频', metric(m.frequencyMhz, 'MHz')],
    ['面积', metric(m.dieAreaUm2, 'µm²')],
    ['单元数', metric(m.cellCount)],
    ['DRC', metric(m.drcCount)],
    ['TDRC', metric(m.tdrcCount)],
    [
      '标准单元密度',
      metric(m.stdCellUtilization == null ? null : m.stdCellUtilization * 100, '%'),
    ],
    ['功耗', metric(m.powerMw, 'mW')],
    ...(m.irDropMv == null ? [] : [['压降', metric(m.irDropMv, 'mV')]]),
    ...(m.irDropRatio == null
      ? []
      : [['最差电压偏差', metric(m.irDropRatio * 100, '%')]]),
    ...(m.vddDropRatio == null
      ? []
      : [['VDD 供电压降', metric(m.vddDropRatio * 100, '%')]]),
    ...(m.vssBounceRatio == null
      ? []
      : [['VSS 地弹', metric(m.vssBounceRatio * 100, '%')]]),
  ]
})
</script>
<template>
  <section class="ecos-ai card" aria-label="交付成绩单">
    <header class="banner" :data-state="delivery.readyForTapeout ? 'pass' : 'warn'">
      <h3>
        {{
          delivery.readyForTapeout ? '签核通过，可以流片' : '部分交付 · 请核对签核清单'
        }}
      </h3>
      <code>{{ delivery.workspaceId }}</code>
    </header>
    <slot name="layoutPreview" :artifact-id="delivery.layoutPreviewArtifactId" />
    <dl class="grid">
      <div v-for="[name, value] in metrics" :key="name">
        <dt>{{ name }}</dt>
        <dd>{{ value }}</dd>
      </div>
    </dl>
    <h3>签核清单</h3>
    <div class="grid">
      <div v-for="g in gates" :key="g.id" class="stack" :data-gate="g.id">
        <strong>{{ g.label }}</strong
        ><span class="pill" :data-state="g.status ?? 'unavailable'">{{
          g.status ? statusNames[g.status] : '暂无结果'
        }}</span
        ><small v-if="g.detail">{{ g.detail }}</small>
      </div>
    </div>
    <template v-if="delivery.nextSteps.length"
      ><strong>下一步</strong>
      <ul>
        <li v-for="step in delivery.nextSteps" :key="step">{{ step }}</li>
      </ul></template
    >
    <footer>
      <button
        type="button"
        class="primary"
        :disabled="busy"
        @click="$emit('exportSignoff', delivery.workspaceId)"
      >
        导出签核报告
      </button>
      <button
        type="button"
        :disabled="busy"
        @click="$emit('openLayout', delivery.workspaceId)"
      >
        查看版图
      </button>
      <button
        type="button"
        :disabled="busy"
        @click="$emit('openSignoff', delivery.workspaceId)"
      >
        查看签核详情
      </button>
      <slot name="secondaryActions" :delivery="delivery" />
    </footer>
  </section>
</template>
<style scoped src="./card.css"></style>
<style scoped src="./status.css"></style>
<style scoped src="./monitor.css"></style>
<style scoped>
.card {
  container-type: inline-size;
}
.banner {
  padding: 0.65rem;
  border-inline-start: 4px solid currentColor;
  background: var(--ecos-ai-surface-alt);
}
.grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.5rem;
}
@container (min-width: 27rem) {
  div.grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@container (min-width: 34rem) {
  dl.grid {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
@container (min-width: 52rem) {
  div.grid {
    grid-template-columns: repeat(6, minmax(0, 1fr));
  }
}
.grid > div {
  padding: 0.65rem;
  border-radius: var(--ecos-ai-radius);
  background: var(--ecos-ai-surface-alt);
}
.pill {
  justify-self: start;
}
dt {
  font-size: 0.78rem;
}
dd {
  font-size: 1rem;
}
</style>
