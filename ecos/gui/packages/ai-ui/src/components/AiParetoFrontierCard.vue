<script setup lang="ts">
import type { PpaParetoSolution } from '@ecos/ai-core'
import { metric } from './metric'
defineProps<{
  solutions: readonly PpaParetoSolution[]
  mode: 'autopilot' | 'tuning'
  busy?: boolean
  showOpenLayout?: boolean
  recommendedWorkspaceId?: string | null
}>()
defineEmits<{
  previewAdopt: [solution: PpaParetoSolution]
  harden: [workspaceId: string]
  select: [solution: PpaParetoSolution]
  openLayout: [workspaceId: string]
}>()
</script>
<template>
  <section v-if="solutions.length" class="ecos-ai card" aria-label="Pareto 前沿方案对比">
    <h3>Pareto 前沿方案对比</h3>
    <div class="solutions">
      <article
        v-for="s in solutions"
        :key="s.workspaceId"
        :class="{ recommended: s.workspaceId === recommendedWorkspaceId }"
      >
        <div class="row">
          <strong class="pill" data-state="active">{{ s.tradeoffLabel }}</strong>
          <span class="pill" :data-state="s.goalSatisfied ? 'pass' : 'warn'">{{
            s.goalSatisfied ? '已达标' : '未达标'
          }}</span>
          <span
            v-if="s.workspaceId === recommendedWorkspaceId"
            class="pill"
            data-state="pass"
            >AI 推荐</span
          >
        </div>
        <strong>{{ s.label }}</strong
        ><small>{{ s.workspaceId }}</small>
        <dl>
          <dt>Fmax</dt>
          <dd>{{ metric(s.metrics.frequencyMaxMhz, 'MHz') }}</dd>
          <dt>芯片面积</dt>
          <dd>{{ metric(s.metrics.dieArea, 'µm²') }}</dd>
          <dt>总功耗</dt>
          <dd>
            {{
              metric(
                s.metrics.powerTotalUw == null ? null : s.metrics.powerTotalUw / 1000,
                'mW',
              )
            }}
          </dd>
          <dt>DRC</dt>
          <dd>{{ metric(s.metrics.drcCount) }}</dd>
          <template v-if="s.metrics.tdrcCount != null"
            ><dt>TDRC</dt>
            <dd>{{ metric(s.metrics.tdrcCount) }}</dd></template
          >
          <dt>Hold WNS</dt>
          <dd>{{ metric(s.metrics.holdWns, 'ns') }}</dd>
          <dt>Setup WNS</dt>
          <dd>{{ metric(s.metrics.setupWns, 'ns') }}</dd>
        </dl>
        <div v-if="s.sets.length" class="inset">
          <small>参数覆盖</small
          ><code v-for="setting in s.sets" :key="setting">{{ setting }}</code>
        </div>
        <footer>
          <template v-if="mode === 'tuning'">
            <button type="button" :disabled="busy" @click="$emit('previewAdopt', s)">
              预览并采纳
            </button>
            <button
              type="button"
              class="primary"
              :disabled="busy"
              @click="$emit('harden', s.workspaceId)"
            >
              一键补跑 Harden
            </button>
          </template>
          <button
            v-else
            type="button"
            class="primary"
            :disabled="busy"
            @click="$emit('select', s)"
          >
            选此方案出 GDS
          </button>
          <button
            v-if="showOpenLayout"
            type="button"
            :disabled="busy"
            @click="$emit('openLayout', s.workspaceId)"
          >
            查看版图
          </button>
        </footer>
      </article>
    </div>
  </section>
</template>
<style scoped src="./card.css"></style>
<style scoped src="./status.css"></style>
<style scoped src="./monitor.css"></style>
<style scoped>
.solutions {
  display: grid;
  gap: 0.75rem;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
}
article {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  padding: 0.75rem;
  border: 1px solid var(--ecos-ai-border);
  border-radius: var(--ecos-ai-radius);
  min-width: 0;
}
.recommended {
  border-color: var(--ecos-ai-accent);
}
dd {
  text-align: right;
}
footer {
  margin-top: auto;
}
</style>
