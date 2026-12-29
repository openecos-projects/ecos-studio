<script setup lang="ts">
import {
  AUTOPILOT_GOAL_MODES,
  AUTOPILOT_RTL_POLICIES,
  DEFAULT_AUTOPILOT_RTL_POLICY,
  LOCAL_SERVER_AUTOPILOT_BUDGET,
  type AutopilotGoalMode,
  type AutopilotRtlPolicy,
  type DesignSpecTargets,
  type PpaSearchMode,
} from '@ecos/ai-core'
defineProps<{ showWallBudget?: boolean; disabled?: boolean }>()
const goalMode = defineModel<AutopilotGoalMode>('goalMode', { default: 'safe_pass' })
const searchMode = defineModel<PpaSearchMode>('searchMode', { default: 'quick_converge' })
const rtlPolicy = defineModel<AutopilotRtlPolicy>('rtlPolicy', {
  default: DEFAULT_AUTOPILOT_RTL_POLICY,
})
const targetFrequencyMhz = defineModel<number | null>('targetFrequencyMhz')
const maxWallSec = defineModel<number | null>('maxWallSec')
const hardTargets = defineModel<DesignSpecTargets | null>('hardTargets')
const goals = {
  safe_pass: '稳妥跑通',
  balanced_ppa: '平衡性能、功耗与面积',
  target_frequency: '指定目标主频',
  min_area: '面积优先',
  min_power: '低功耗优先',
}
const policies = {
  confirm_before_edit: ['修改前确认', '每次修改 RTL 前暂停，先由你审阅差异。'],
  auto_fix_with_fastcheck: [
    '预检后自动修复',
    '语法预检通过后自动修改 RTL 并保留备份。预检无法保证功能一致，请复核仿真结果。',
  ],
  never_edit: ['禁止修改 RTL', '仅调整后端参数。遇到 RTL 问题时，需要你手动处理。'],
}
const limits = [
  ['maxDieAreaUm2', '芯片面积上限 (µm²)'],
  ['maxPowerMw', '功耗上限 (mW)'],
  ['maxTdrcCount', 'TDRC 上限'],
] as const
const localHours = LOCAL_SERVER_AUTOPILOT_BUDGET.maxWallSec / 3600
function reading(event: Event) {
  const input = event.target as HTMLInputElement
  return input.validity.valid && Number.isFinite(input.valueAsNumber)
    ? input.valueAsNumber
    : null
}
function setHours(event: Event) {
  const hours = reading(event)
  maxWallSec.value = hours === null ? null : Math.round(hours * 3600)
}
</script>
<template>
  <section class="ecos-ai card" aria-label="PPA 优化设置">
    <h3>优化目标</h3>
    <div class="fields">
      <label class="stack"
        >设计目标<select v-model="goalMode" :disabled="disabled">
          <option v-for="goal in AUTOPILOT_GOAL_MODES" :key="goal" :value="goal">
            {{ goals[goal] }}
          </option>
        </select></label
      >
      <label v-if="goalMode === 'target_frequency'" class="stack"
        >目标主频 (MHz)<input
          type="number"
          min="1"
          max="10000"
          step="any"
          :disabled="disabled"
          :value="targetFrequencyMhz"
          @input="targetFrequencyMhz = reading($event)"
      /></label>
      <label class="stack"
        >搜索模式<select v-model="searchMode" :disabled="disabled">
          <option value="quick_converge">快速达标</option>
          <option value="deep_pareto">深度 Pareto 寻优</option>
        </select></label
      >
    </div>
    <small>{{
      searchMode === 'deep_pareto'
        ? '比较多组候选的性能、功耗与面积，运行时间更长。'
        : '优先找到满足约束的方案，减少额外计算。'
    }}</small>
    <label class="stack"
      >RTL 修改策略<select v-model="rtlPolicy" :disabled="disabled">
        <option v-for="policy in AUTOPILOT_RTL_POLICIES" :key="policy" :value="policy">
          {{ policies[policy][0] }}
        </option>
      </select>
      <small :data-state="rtlPolicy === 'auto_fix_with_fastcheck' ? 'warn' : undefined">{{
        policies[rtlPolicy][1]
      }}</small></label
    >
    <label v-if="showWallBudget" class="stack"
      >运行时间上限（小时）
      <input
        type="number"
        min="0.001"
        step="any"
        :disabled="disabled"
        :placeholder="String(localHours)"
        :value="maxWallSec == null ? '' : maxWallSec / 3600"
        @input="setHours"
      />
      <small>{{
        maxWallSec == null || maxWallSec === LOCAL_SERVER_AUTOPILOT_BUDGET.maxWallSec
          ? '本地服务器默认 ' + localHours + ' 小时'
          : '自定义 ' + Number((maxWallSec / 3600).toFixed(3)) + ' 小时'
      }}</small></label
    >
    <details>
      <summary>硬性约束（可选）</summary>
      <div class="fields">
        <label v-for="[key, title] in limits" :key="key" class="stack"
          >{{ title
          }}<input
            type="number"
            min="0"
            :step="key === 'maxTdrcCount' ? 1 : 'any'"
            :disabled="disabled"
            placeholder="不限"
            :value="hardTargets?.[key]"
            @input="hardTargets = { ...hardTargets, [key]: reading($event) }"
        /></label>
      </div>
    </details>
  </section>
</template>
<style scoped src="./card.css"></style>
<style scoped src="./status.css"></style>
<style scoped src="./monitor.css"></style>
<style scoped>
.fields {
  display: grid;
  gap: 0.75rem;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
}
</style>
