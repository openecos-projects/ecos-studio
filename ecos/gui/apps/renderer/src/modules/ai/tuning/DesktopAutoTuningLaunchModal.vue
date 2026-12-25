<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { ref } from 'vue'
import {
  buildLocalServerTuningBudget,
  mergeTuningTargets,
  MAX_TUNING_ROUNDS,
  MAX_TUNING_CANDIDATES_PER_ROUND,
  type TuningObjective,
  type TuningPlannerMode,
} from '@ecos/ai-core/tuning'
import type { DesignSpecTargets, PpaSearchMode } from '@ecos/ai-core/ppa'
import type { TuningStartRequest } from '@ecos-studio/shared'
import DesktopAiDialog from '../DesktopAiDialog.vue'

const props = defineProps<{
  projectRoot: string
  workspaceId: string
  busy: boolean
  error: string
}>()
const emit = defineEmits<{ close: []; start: [request: TuningStartRequest] }>()
const objective = ref<TuningObjective>('balanced')
const mode = ref<PpaSearchMode>('quick_converge')
const plannerMode = ref<TuningPlannerMode>('auto')
const budget = ref(buildLocalServerTuningBudget(mode.value))
const hours = ref((budget.value.maxWallSec ?? 0) / 3600)
const fields = [
  ['targetFrequencyMhz', '目标主频 (MHz)'],
  ['maxDieAreaUm2', '芯片面积上限 (µm²)'],
  ['maxPowerMw', '功耗上限 (mW)'],
  ['maxTdrcCount', 'TDRC 上限'],
] as const
const limits = ref<DesignSpecTargets>({})
function setLimit(key: (typeof fields)[number][0], event: Event) {
  const input = event.target as HTMLInputElement
  limits.value[key] = input.value === '' ? null : input.valueAsNumber
}
function launch() {
  const targets = mergeTuningTargets(limits.value, {
    objective: objective.value,
    fromStep: 'synthesis',
    toStep: 'emir',
  })
  emit('start', {
    projectRoot: props.projectRoot,
    sourceWorkspaceId: props.workspaceId,
    plannerMode: plannerMode.value,
    targets,
    budget: {
      ...budget.value,
      mode: mode.value,
      maxWallSec: Math.round(hours.value * 3600),
    },
  })
}
</script>
<template>
  <DesktopAiDialog
    :title="ui('启动自动调参')"
    :busy="busy"
    :error="error"
    @close="emit('close')"
  >
    <form @submit.prevent="launch">
      <p>
        {{ ui('源工作区 ·') }} {{ workspaceId }}　{{
          ui('候选方案在独立工作区运行，采纳前需确认。')
        }}
      </p>
      <fieldset :disabled="busy">
        <div class="ai-fields">
          <label
            >{{ ui('优化目标')
            }}<select v-model="objective" class="ai-input">
              <option value="balanced">{{ ui('均衡') }}</option>
              <option value="timing">{{ ui('时序优先') }}</option>
              <option value="area">{{ ui('面积优先') }}</option>
              <option value="power">{{ ui('低功耗') }}</option>
            </select></label
          >
          <label
            >{{ ui('搜索模式')
            }}<select
              v-model="mode"
              class="ai-input"
              @change="budget = buildLocalServerTuningBudget(mode)"
            >
              <option value="quick_converge">{{ ui('快速达标') }}</option>
              <option value="deep_pareto">{{ ui('深度 Pareto 寻优') }}</option>
            </select></label
          >
          <label
            >{{ ui('规划方式')
            }}<select v-model="plannerMode" class="ai-input">
              <option value="auto">{{ ui('自动') }}</option>
              <option value="deterministic">{{ ui('离线确定性引擎') }}</option>
              <option value="step_approval">{{ ui('逐轮批准') }}</option>
            </select></label
          >
        </div>
        <div class="ai-fields">
          <label
            >{{ ui('运行时间上限（小时）')
            }}<input
              class="ai-input"
              type="number"
              required
              v-model.number="hours"
              min="0.001"
              max="596"
              step="any"
          /></label>
          <label
            >{{ ui('最多轮数')
            }}<input
              class="ai-input"
              type="number"
              required
              v-model.number="budget.maxRounds"
              min="1"
              :max="MAX_TUNING_ROUNDS"
          /></label>
          <label
            >{{ ui('每轮候选数')
            }}<input
              class="ai-input"
              type="number"
              required
              v-model.number="budget.candidatesPerRound"
              min="1"
              :max="MAX_TUNING_CANDIDATES_PER_ROUND"
          /></label>
        </div>
        <div class="ai-row">
          <label class="ai-choice"
            ><input type="checkbox" v-model="budget.enableSynthesisScreen" />{{
              ui('L1 综合快筛')
            }}</label
          >
          <label class="ai-choice">
            <input
              type="checkbox"
              v-model="budget.enablePreRouteCongestionGate"
              aria-describedby="pre-route-risk-note"
            />
            {{ ui('L2 布线前风险提示') }}
          </label>
          <span id="pre-route-risk-note" class="ai-note">{{
            ui('发现拥塞风险时仅提示，不会自动终止运行。')
          }}</span>
        </div>
        <strong>{{ ui('硬性约束（可选）') }}</strong>
        <div class="ai-fields">
          <label v-for="[key, label] in fields" :key="key"
            >{{ ui(label)
            }}<input
              class="ai-input"
              type="number"
              :min="key === 'targetFrequencyMhz' ? 1 : 0"
              :step="key === 'maxTdrcCount' ? 1 : 'any'"
              :placeholder="ui('不限')"
              @input="setLimit(key, $event)"
          /></label>
        </div>
        <button class="ai-btn primary">{{ ui('确认启动调参') }}</button>
      </fieldset>
    </form>
  </DesktopAiDialog>
</template>
<style scoped>
fieldset,
form {
  display: grid;
  min-width: 0;
  gap: 18px;
}
button {
  justify-self: end;
}
</style>
