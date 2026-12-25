<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { jumpLabel, type DiagnosticJump } from './diagnosticActions'
import { isWorkspaceRepairAction, type RemediationAction } from '@ecos-studio/shared'
import { computed, ref, watch } from 'vue'
import {
  actionLabels,
  formatDiagnosisReport,
  type FailureDiagnosis,
  type FailureAction,
} from './failureDiagnosis'
import { copyFlowLogText } from '../flowLogCopy'
import { copyText } from './workbenchExport'
import { useWorkbenchI18n } from './workbenchV2I18n'

const props = defineProps<{ diagnosis: FailureDiagnosis }>()
const emit = defineEmits<{
  jump: [jump: DiagnosticJump]
  bundle: []
  agent: []
  analysis: []
  fix: [action: FailureAction]
  'inspect-step': [step: string]
  'open-source': [location: NonNullable<FailureDiagnosis['location']>]
}>()
const { w, label, openSourceLabel } = useWorkbenchI18n()
const primary = computed(() => props.diagnosis.actions[0])
const cliCommand = computed(
  () => props.diagnosis.actions.find((action) => action.cli_command)?.cli_command,
)
function knownAction(key?: string): key is FailureAction {
  return !!key && Object.keys(actionLabels).includes(key)
}
const eccActions = new Map<string, [FailureAction, string, string]>([
  [
    'open_macro_editor',
    ['open_macros', 'Place macros in Chip Viewer', '在版图视图中摆放宏单元'],
  ],
  ['run_doctor', ['open_doctor', 'Check tool availability', '检查工具可用性']],
  ['reduce_parallelism', ['open_params', 'Reduce parallelism', '降低并行度']],
  ['resume', ['resume', 'Resume the flow', '继续流程']],
  ['set_design_top', ['open_config', 'Set the design top module', '设置设计顶层模块']],
  ['add_rtl', ['open_config', 'Add the missing RTL source', '添加缺失的 RTL 源文件']],
  ['open_source', ['open_config', 'Open RTL source', '打开 RTL 源文件']],
  ['edit_timing_constraints', ['open_config', 'Edit timing constraints', '编辑时序约束']],
  ['inspect_inputs', ['open_config', 'Inspect design inputs', '检查设计输入']],
  ['inspect_checklist', ['open_checklist', 'Inspect the checklist', '检查清单']],
])
const coords = computed(() =>
  props.diagnosis.actions.some((a) => a.ui_target === 'chip_viewer.coords'),
)
const ask = computed(
  () =>
    props.diagnosis.confidence !== 'confirmed' ||
    props.diagnosis.actions.some((a) => a.tier === 'decision' || a.ui_target === 'agent'),
)
function jump(action: RemediationAction): DiagnosticJump {
  return {
    action,
    step: props.diagnosis.causeStep ?? props.diagnosis.step ?? undefined,
    facts: props.diagnosis.facts,
  }
}
function legacy(action?: RemediationAction) {
  const key = action?.ui_target
  return knownAction(key)
    ? key
    : (eccActions.get(action?.id ?? '')?.[0] ?? props.diagnosis.actionHint)
}
function actionLabel(action?: RemediationAction) {
  if (!action) return w(actionLabels[props.diagnosis.actionHint])
  if (knownAction(action.label_key)) return w(actionLabels[action.label_key])
  const entry = eccActions.get(action.id)
  if (entry && !action.ui_target) return label(entry[1], entry[2])
  return jumpLabel(jump(action), label)
}
function activate(action?: RemediationAction) {
  if (!action) return emit('fix', props.diagnosis.actionHint)
  if (
    (action.id === 'open_source' ||
      ['source_editor', 'location'].includes(action.ui_target ?? '')) &&
    props.diagnosis.location
  )
    return emit('open-source', props.diagnosis.location)
  if (isWorkspaceRepairAction(action.id)) return emit('jump', jump(action))
  if (action.ui_target === 'agent') return emit('agent')
  if (
    action.ui_target === 'chip_viewer.macro_placement' ||
    action.id === 'open_macro_editor'
  )
    return emit('fix', 'open_macros')
  if (
    [
      'chip_viewer.coords',
      'step_config',
      'resource_manager',
      'source_editor',
      'location',
    ].includes(action.ui_target ?? '')
  )
    return emit('jump', jump(action))
  emit('fix', legacy(action))
}
const impacted = computed(() => [
  ...new Set([
    ...(props.diagnosis.blockedSteps ?? []),
    ...(props.diagnosis.affectedSteps ?? []),
  ]),
])
const feedback = ref('')
watch(
  () => props.diagnosis.fingerprint,
  () => {
    feedback.value = ''
  },
)
async function copy(text: string, report = false) {
  const copied = report ? (await copyFlowLogText(text)).ok : await copyText(text)
  feedback.value = w(copied ? 'copied' : 'copyFailed')
}
</script>

<template>
  <article class="tech-card wb-card wb-stack" role="status">
    <div class="wb-row">
      <strong :class="diagnosis.category === 'flow_gate' ? 'wb-warn' : 'wb-bad'">{{
        w(diagnosis.category)
      }}</strong>
      <code class="wb-pill font-mono-tech">#{{ diagnosis.fingerprint }}</code>
      <span class="wb-pill">{{
        diagnosis.confidence === 'unknown'
          ? label('Unknown confidence', '置信度未知')
          : w(diagnosis.confidence)
      }}</span>
      <span v-if="diagnosis.inferredFromLog" class="wb-muted">{{
        label('Inferred from log', '根据日志推断')
      }}</span>
      <span v-if="diagnosis.causeStep || diagnosis.step" class="wb-pill"
        >{{ label('Cause', '根因') }} ·
        {{ stepTitleFor((diagnosis.causeStep || diagnosis.step)!) }}</span
      >
      <span v-if="diagnosis.substage" class="wb-pill">{{ diagnosis.substage }}</span>
    </div>
    <p>{{ diagnosis.summary }}</p>
    <div v-if="diagnosis.factsChips?.length" class="wb-row">
      <span
        v-for="chip in diagnosis.factsChips"
        :key="chip.label"
        class="wb-pill tabular-nums"
      >
        <span class="wb-muted">{{ chip.label }}</span> · {{ chip.value }}
      </span>
    </div>
    <p v-if="impacted.length" class="wb-muted">
      {{ label('Affected steps', '受影响步骤') }} ·
      {{ impacted.map(stepTitleFor).join(', ') }}
    </p>
    <div class="wb-row">
      <button
        v-if="diagnosis.location"
        class="wb-button font-mono-tech"
        @click="emit('open-source', diagnosis.location)"
      >
        {{ openSourceLabel(`${diagnosis.location.file}:${diagnosis.location.line}`) }}
      </button>
      <button class="wb-button wb-primary" @click="activate(primary)">
        {{ actionLabel(primary) }}
      </button>
      <button
        v-if="diagnosis.causeStep || diagnosis.step"
        class="wb-button"
        @click="emit('inspect-step', (diagnosis.causeStep || diagnosis.step)!)"
      >
        {{ label('Open Step & Configure', '打开步骤详情与配置') }}
      </button>
      <button
        v-for="a in diagnosis.actions
          .slice(1)
          .filter((a) => a.ui_target !== 'agent' || isWorkspaceRepairAction(a.id))"
        :key="a.id"
        class="wb-button"
        @click="activate(a)"
      >
        {{ actionLabel(a) }}
      </button>
      <button v-if="coords" class="wb-button" @click="emit('analysis')">
        {{ label('Engineering analysis', '工程分析') }}
      </button>
      <button class="wb-button" @click="emit('bundle')">
        {{ label('Export Bundle', '导出诊断包') }}
      </button>
      <button
        v-if="
          ask && (primary?.ui_target !== 'agent' || isWorkspaceRepairAction(primary?.id))
        "
        class="wb-button"
        @click="emit('agent')"
      >
        {{ label('Ask Copilot', '交给 Copilot 排查') }}
      </button>
      <button
        v-if="cliCommand"
        class="wb-button"
        :title="cliCommand"
        @click="copy(cliCommand)"
      >
        {{ label('Copy CLI command', '复制 CLI 命令') }}
      </button>
      <button class="wb-button" @click="copy(formatDiagnosisReport(diagnosis), true)">
        {{ w('report') }}
      </button>
      <span v-if="feedback">{{ feedback }}</span>
    </div>
    <p v-for="suggestion in diagnosis.suggestions" :key="suggestion" class="wb-muted">
      {{ suggestion }}
    </p>
    <details v-if="diagnosis.excerpt.length">
      <summary>{{ w('logs') }}</summary>
      <pre class="wb-log font-mono-tech">{{ diagnosis.excerpt.join('\n') }}</pre>
    </details>
  </article>
</template>
