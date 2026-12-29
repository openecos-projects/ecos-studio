<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { computed, ref, watch } from 'vue'
import { AiPpaOptionsPanel } from '@ecos/ai-ui'
import {
  AUTOPILOT_STAGES,
  autopilotStageLabel,
  DEFAULT_AUTOPILOT_RTL_POLICY,
  LOCAL_SERVER_AUTOPILOT_BUDGET,
  type AutopilotGoalMode,
  type AutopilotRtlPolicy,
  type AutopilotStartMode,
} from '@ecos/ai-core/autopilot'
import type { DesignSpecTargets, PpaSearchMode } from '@ecos/ai-core/ppa'
import type { AutopilotStartRequest } from '@ecos-studio/shared'
const props = defineProps<{
  projectRoot: string
  workspaceId: string
  busy: boolean
  manualActiveRunId?: string | null
  hasExistingProgress?: boolean
  useMpc66?: boolean
  defaultFrequencyMhz?: number | null
}>()
const emit = defineEmits<{ start: [request: AutopilotStartRequest] }>()
const goalMode = ref<AutopilotGoalMode>('safe_pass')
const searchMode = ref<PpaSearchMode>('quick_converge')
const rtlPolicy = ref<AutopilotRtlPolicy>(DEFAULT_AUTOPILOT_RTL_POLICY)
const ppaPreflight = ref(false)
const confirmed = ref(false)
function validDefaultFrequency(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}
const frequency = ref<number | null>(validDefaultFrequency(props.defaultFrequencyMhz))
const frequencyEdited = ref(false)
const limits = ref<DesignSpecTargets | null>(null)
const seconds = ref<number | null>(LOCAL_SERVER_AUTOPILOT_BUDGET.maxWallSec)
watch(
  () => props.projectRoot,
  () => {
    frequencyEdited.value = false
    frequency.value = validDefaultFrequency(props.defaultFrequencyMhz)
  },
)
watch(
  () => props.defaultFrequencyMhz,
  (next) => {
    if (!frequencyEdited.value) frequency.value = validDefaultFrequency(next)
  },
)
function onFrequencyUpdate(value: number | null | undefined) {
  frequencyEdited.value = true
  frequency.value = value ?? null
}
function preferredStartMode(): AutopilotStartMode {
  if (props.manualActiveRunId) return 'attach_active'
  if (props.hasExistingProgress) return 'resume_existing'
  return 'fresh'
}
const startMode = ref<AutopilotStartMode>(preferredStartMode())
watch(
  () => [props.manualActiveRunId, props.hasExistingProgress] as const,
  () => {
    const preferred = preferredStartMode()
    if (preferred === 'attach_active') {
      startMode.value = 'attach_active'
      ppaPreflight.value = false
      return
    }
    if (startMode.value === 'attach_active') startMode.value = preferred
    else if (preferred === 'resume_existing' && startMode.value === 'fresh')
      startMode.value = 'resume_existing'
    else if (preferred === 'fresh' && startMode.value === 'resume_existing')
      startMode.value = 'fresh'
  },
)
watch(
  [rtlPolicy, () => props.workspaceId],
  () => {
    confirmed.value = false
  },
  { flush: 'sync' },
)
watch(
  () => props.workspaceId,
  () => {
    startMode.value = preferredStartMode()
    if (startMode.value === 'attach_active') ppaPreflight.value = false
  },
  { flush: 'sync' },
)
const submitLabel = computed(() => {
  if (startMode.value === 'attach_active') return ui('接管当前运行并启动 AI 托管')
  if (startMode.value === 'resume_existing') return ui('从当前进度续接 AI 托管')
  return ui('启动 AI 托管')
})
const needsConfirmation = computed(
  () =>
    startMode.value !== 'attach_active' && rtlPolicy.value === 'auto_fix_with_fastcheck',
)
const disabledReason = computed(() => {
  if (props.busy) return ui('正在连接或提交托管任务。')
  if (!props.workspaceId) return ui('请先选择工作区。')
  if (startMode.value === 'attach_active' && !props.manualActiveRunId)
    return ui('当前没有可接管的运行任务。')
  if (goalMode.value === 'target_frequency' && !(Number(frequency.value) > 0))
    return ui('请先填写目标主频。')
  if (needsConfirmation.value && !confirmed.value)
    return ui('请先勾选确认自动修改 RTL 策略。')
  return ''
})
function launch() {
  if (disabledReason.value) return
  const target = goalMode.value === 'target_frequency' ? frequency.value : null
  confirmed.value = false
  emit('start', {
    projectRoot: props.projectRoot,
    workspaceId: props.workspaceId,
    startMode: startMode.value,
    ...(startMode.value === 'attach_active' && props.manualActiveRunId
      ? { attachRunId: props.manualActiveRunId }
      : {}),
    rtlPolicy: rtlPolicy.value,
    ppaPreflight: startMode.value === 'attach_active' ? false : ppaPreflight.value,
    useMpc66: Boolean(props.useMpc66),
    goalMode: goalMode.value,
    searchMode: searchMode.value,
    budget: {
      ...LOCAL_SERVER_AUTOPILOT_BUDGET,
      maxWallSec: seconds.value ?? LOCAL_SERVER_AUTOPILOT_BUDGET.maxWallSec,
    },
    ...(target ? { targetFrequencyMhz: target } : {}),
    ...(limits.value ? { hardTargets: { ...limits.value } } : {}),
  })
}
</script>
<template>
  <details>
    <summary>{{ ui('③ 运行后端 / AI 托管 · 查看托管流程') }}</summary>
    <ol class="roadmap" :aria-label="ui('托管流程')">
      <li v-for="(stage, i) in AUTOPILOT_STAGES" :key="stage" :data-stage="stage">
        <span>0{{ i + 1 }}</span
        >{{ ui(autopilotStageLabel(stage)) }}
      </li>
    </ol>
  </details>
  <form class="setup" @submit.prevent="launch">
    <div v-if="manualActiveRunId || hasExistingProgress" class="launch-intro">
      <label class="start-mode">
        {{ ui('启动方式') }}
        <select
          v-model="startMode"
          :aria-label="ui('启动方式')"
          :disabled="busy || !!manualActiveRunId"
        >
          <option v-if="manualActiveRunId" value="attach_active">
            {{ ui('接管当前运行中的任务（推荐）') }}
          </option>
          <option
            v-if="!manualActiveRunId && hasExistingProgress"
            value="resume_existing"
          >
            {{ ui('从当前进度续接（--resume · 推荐）') }}
          </option>
          <option value="fresh">{{ ui('全新开始托管') }}</option>
        </select>
      </label>
      <p v-if="startMode === 'attach_active'" class="mode-hint">
        {{ ui('不会中断或重跑当前手动任务；任务结束后由 AI 自动诊断、修复与签核。') }}
      </p>
      <p v-else-if="startMode === 'resume_existing'" class="mode-hint">
        {{ ui('保留已完成步骤，直接沿当前进度续跑或诊断修复，跳过重复综合摸底。') }}
      </p>
    </div>
    <AiPpaOptionsPanel
      v-model:goal-mode="goalMode"
      v-model:search-mode="searchMode"
      v-model:rtl-policy="rtlPolicy"
      :target-frequency-mhz="frequency"
      @update:target-frequency-mhz="onFrequencyUpdate"
      v-model:max-wall-sec="seconds"
      v-model:hard-targets="limits"
      show-wall-budget
      :disabled="busy"
    />
    <aside>
      <h3>{{ ui('本次托管') }}</h3>
      <p class="summary">
        <i class="ri-time-line" /> {{ ui('最多') }}
        {{
          Number(
            ((seconds ?? LOCAL_SERVER_AUTOPILOT_BUDGET.maxWallSec) / 3600).toFixed(3),
          )
        }}
        {{ ui('小时 ·') }} {{ LOCAL_SERVER_AUTOPILOT_BUDGET.maxRepairRounds }}
        {{ ui('轮修复') }}
      </p>
      <p>
        {{
          ui(
            '无需配置大模型，离线确定性引擎即可运行。已配置的 Ollama、vLLM、CLI 或 BYOK 模型可参与规划与修复。',
          )
        }}
      </p>
      <p>{{ ui('签核完成后，请复核交付成绩单及最终版图。') }}</p>
      <label v-if="needsConfirmation"
        ><input type="checkbox" v-model="confirmed" :disabled="busy" required />{{
          ui('我已确认本次会话的 RTL 修改策略')
        }}</label
      >
      <label v-if="startMode !== 'attach_active'"
        ><input v-model="ppaPreflight" type="checkbox" :disabled="busy" />{{
          ui('启动前运行快速 PPA 估算（可选，仅作参考、不阻塞启动）')
        }}</label
      >
      <p v-if="disabledReason" class="mode-hint" role="status">{{ disabledReason }}</p>
      <button :disabled="!!disabledReason" type="submit">
        <i class="ri-play-fill" /> {{ submitLabel }}
      </button>
    </aside>
  </form>
</template>
<style scoped>
.roadmap,
.setup {
  display: grid;
  gap: 14px;
  grid-template-columns: minmax(0, 1.8fr) minmax(260px, 1fr);
}
.launch-intro {
  grid-column: 1 / -1;
  display: grid;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-secondary);
}
.start-mode {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  color: var(--text-secondary);
}
.start-mode select {
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 7px 10px;
  color: var(--text-primary);
  background: var(--bg-primary);
  font: inherit;
}
.mode-hint {
  margin: 0;
  color: var(--text-secondary);
}
.roadmap {
  grid-template-columns: repeat(6, minmax(0, 1fr));
  padding: 0;
  margin: 6px 0 10px;
  list-style: none;
  gap: 6px;
}
li {
  display: grid;
  gap: 6px;
  font-weight: 600;
  border-top: 2px solid var(--accent-color);
  padding: 10px 12px;
  background: var(--bg-secondary);
  border-radius: 4px;
}
li span {
  font: 600 12px monospace;
  color: var(--accent-ink);
}
aside {
  display: flex;
  flex-direction: column;
  gap: 16px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  padding: 18px;
  border-radius: 9px;
  line-height: 1.65;
}
h3,
p {
  margin: 0;
}
p {
  color: var(--text-secondary);
}
.summary {
  font-weight: 600;
  color: var(--accent-ink);
}
label {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: auto;
}
button {
  background: var(--accent-color);
  color: var(--accent-contrast, #fff);
  font-weight: 600;
  padding: 11px;
  border-radius: 6px;
  cursor: pointer;
}
button:disabled {
  opacity: 0.52;
  cursor: default;
}
@media (max-width: 920px) {
  .setup {
    grid-template-columns: 1fr;
  }
  .roadmap {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
</style>
