<script setup lang="ts">
import { runtimeText } from '@/i18n/messages'
import { computed, onScopeDispose, ref, watch } from 'vue'
import { useTuningEligibility } from '@/composables/useTuningEligibility'
import {
  isWorkspaceRepairAction,
  validRepairWorkspaceId,
  type DiagnosticRecord,
  type PersistedStepNotice,
  type RemediationAction,
  type WorkspaceDiagnosticInput,
  type WorkspaceRepairRequest,
} from '@ecos-studio/shared'
import { sameFlowStepName } from '@/api/type'
import { getDesktopApi } from '@/platform/desktop'
import type { DashboardFlowStep } from '@/components/workspace-dashboard/flowDashboardData'
import { jumpLabel, type DiagnosticJump } from './diagnosticActions'
import {
  buildNoticeConfigPlan,
  buildRepairConfigPlan,
  extractActionParameters,
  localizeReadinessSummary,
  localizeStepNotice,
  repairParameterMeta,
  stepDisplayName,
  stepShortLabel,
  suggestCandidateWorkspaceId,
  type EditableRepairField,
} from './diagnosticCopy'
import {
  actionLabels,
  type FailureAction,
  type FailureDiagnosis,
} from './failureDiagnosis'
import { rescuePlan } from './utilizationRescue'
import { useWorkbenchI18n } from './workbenchV2I18n'

export interface RepairAndRunPayload {
  workspaceId?: string
  rerunFromStep?: string
  actionId?: string
}

export interface BlockedStepCause {
  checklist?: boolean
  stepId: string
  label: string
  diagnosis?: FailureDiagnosis
}

const props = defineProps<{
  step: DashboardFlowStep
  diagnosis?: FailureDiagnosis
  blockedBy?: BlockedStepCause
  readinessDiagnostics?: DiagnosticRecord[]
  repairContext?: WorkspaceDiagnosticInput
  workspaceParams?: Record<string, unknown>
  existingWorkspaceIds?: string[]
  busy?: boolean
}>()

const emit = defineEmits<{
  selectStep: [stepId: string]
  repairedAndRun: [payload: RepairAndRunPayload]
  previewRepair: [action: RemediationAction]
  forceRerun: []
  jump: [jump: DiagnosticJump]
  fix: [action: FailureAction]
  openSource: [location: NonNullable<FailureDiagnosis['location']>]
  agent: []
  bundle: []
  params: []
  analysis: []
}>()

const { w, label, openSourceLabel } = useWorkbenchI18n()
const allowed = useTuningEligibility(() =>
  Boolean(
    props.diagnosis ||
    props.step.notices?.some(({ code }) => code === 'place.target_density_ignored') ||
    props.readinessDiagnostics?.some((item) => item.actions?.length),
  ),
)

const sourceWorkspaceId = computed(
  () =>
    props.repairContext?.workspaceId ??
    props.repairContext?.workspacePath.split(/[/\\]/).pop() ??
    'workspace',
)

const fixedFrame = computed(() =>
  Boolean(
    props.workspaceParams?.fixedFrame ||
    props.workspaceParams?.['floorplan.die_builder.mode'] === 'die_size' ||
    props.workspaceParams?.['floorplan.die_builder.mode'] === 'mpc-frame' ||
    /mpc-frame/i.test(props.diagnosis?.rawSummary ?? ''),
  ),
)
const configPlan = computed(() =>
  props.diagnosis
    ? buildRepairConfigPlan(
        props.diagnosis,
        {
          ...props.workspaceParams,
          fixedFrame: fixedFrame.value,
        },
        allowed.value,
      )
    : undefined,
)

const rescue = computed(() =>
  fixedFrame.value || configPlan.value || !allowed.value('floorplan.core_util')
    ? undefined
    : rescuePlan(
        props.workspaceParams?.['floorplan.core_util'],
        props.diagnosis?.overflowPct,
      ),
)
const canToggleInPlace = computed(() => (configPlan.value?.fields.length ?? 0) === 1)

const draftValues = ref<Record<string, unknown>>({})
const applyMode = ref<'fork' | 'in_place'>('fork')
const candidateId = ref('')
const saving = ref(false)
const savePhase = ref<'validating' | 'applying' | ''>('')
const saveError = ref('')

// Inline quick-fix state for actionable step notices (e.g. place.target_density_ignored)
const noticeDrafts = ref<Record<string, unknown>>({})
const noticeSavingKey = ref('')
const noticeError = ref('')

let generation = 0
onScopeDispose(() => {
  ++generation
})

function resetDraft() {
  ++generation
  saving.value = false
  savePhase.value = ''
  saveError.value = ''
  noticeSavingKey.value = ''
  noticeError.value = ''

  const noticeInit: Record<string, unknown> = {}
  for (const notice of props.step.notices ?? []) {
    const noticePlan = buildNoticeConfigPlan(
      notice,
      props.step.id,
      props.workspaceParams,
      allowed.value,
    )
    for (const field of noticePlan?.fields ?? []) {
      noticeInit[field.key] = field.recommendedValue
    }
  }
  noticeDrafts.value = noticeInit

  const plan = configPlan.value
  if (!plan) {
    draftValues.value = {}
    return
  }
  draftValues.value = Object.fromEntries(
    plan.fields.map((field) => [field.key, field.recommendedValue]),
  )
  applyMode.value = plan.preferFork || !canToggleInPlace.value ? 'fork' : 'in_place'
  candidateId.value = suggestCandidateWorkspaceId(
    sourceWorkspaceId.value,
    props.existingWorkspaceIds,
  )
}

watch(
  [
    () => props.step.id,
    () => props.diagnosis?.fingerprint,
    () => props.repairContext?.workspacePath,
    () => configPlan.value?.fields.map(({ key }) => key).join('\0'),
  ],
  resetDraft,
  { immediate: true },
)

function validateField(field: EditableRepairField, rawValue: unknown) {
  const meta = repairParameterMeta(field.key, label)
  let error = ''
  let parsed: unknown = rawValue
  if (field.valueType === 'number' || field.valueType === 'integer') {
    const numeric =
      typeof rawValue === 'number'
        ? rawValue
        : typeof rawValue === 'string' && rawValue.trim()
          ? Number(rawValue)
          : Number.NaN
    if (!Number.isFinite(numeric)) {
      error = label('Enter a valid number.', '请输入有效数字。')
    } else if (field.valueType === 'integer' && !Number.isInteger(numeric)) {
      error = label('Enter an integer value.', '请输入整数。')
    } else if (meta.min !== undefined && numeric < meta.min) {
      error = label(`Value must be ≥ ${meta.min}.`, `取值不能小于 ${meta.min}。`)
    } else if (meta.max !== undefined && numeric > meta.max) {
      error = label(`Value must be ≤ ${meta.max}.`, `取值不能大于 ${meta.max}。`)
    }
    parsed = numeric
  } else if (field.valueType === 'string') {
    if (typeof rawValue !== 'string' || !rawValue.trim()) {
      error = label('Value cannot be empty.', '取值不能为空。')
    } else {
      parsed = rawValue.trim()
    }
  }
  const warning = !error ? meta.riskyHint?.(parsed) : undefined
  const isModifiedFromRecommended =
    String(rawValue ?? '') !== String(field.recommendedValue ?? '')
  return {
    field,
    meta,
    parsed,
    error,
    warning,
    isModifiedFromRecommended,
  }
}

const fieldViews = computed(() =>
  (configPlan.value?.fields ?? []).map((field) =>
    validateField(field, draftValues.value[field.key]),
  ),
)

const candidateError = computed(() => {
  if (applyMode.value !== 'fork') return ''
  const trimmed = candidateId.value.trim()
  if (!validRepairWorkspaceId(trimmed) || trimmed === sourceWorkspaceId.value) {
    return label(
      'Enter a different, valid workspace ID.',
      '请输入有效且不同于当前工作区的名称。',
    )
  }
  return ''
})

const hasValidationError = computed(
  () =>
    Boolean(candidateError.value) || fieldViews.value.some((item) => Boolean(item.error)),
)

const rerunFromStep = computed(
  () => configPlan.value?.rerunFromStep ?? props.diagnosis?.recoveryStartStep,
)

const rerunFromEarlier = computed(() =>
  Boolean(rerunFromStep.value && !sameFlowStepName(rerunFromStep.value, props.step.id)),
)

const saveButtonLabel = computed(() => {
  if (saving.value) {
    return savePhase.value === 'applying'
      ? label('Saving & starting rerun…', '正在保存并启动重跑…')
      : label('Validating configuration…', '正在校验配置…')
  }
  if (rerunFromStep.value) {
    const startName = stepShortLabel(rerunFromStep.value)
    return applyMode.value === 'fork'
      ? label(
          `Save to New Workspace & Rerun from ${startName}`,
          `一键保存并从 ${startName} 重跑`,
        )
      : label(`Save & Rerun from ${startName}`, `一键保存并从 ${startName} 重跑`)
  }
  return label('Save & Rerun', '一键保存并重跑')
})

function updateFieldValue(field: EditableRepairField, event: Event) {
  saveError.value = ''
  const target = event.target as HTMLInputElement
  if (field.valueType === 'boolean') {
    draftValues.value = { ...draftValues.value, [field.key]: target.checked }
  } else {
    draftValues.value = { ...draftValues.value, [field.key]: target.value }
  }
}

function restoreRecommended(field: EditableRepairField) {
  saveError.value = ''
  draftValues.value = { ...draftValues.value, [field.key]: field.recommendedValue }
}

function buildRepairPayload(): {
  request: WorkspaceRepairRequest
  action: RemediationAction
} | null {
  const plan = configPlan.value
  const context = props.repairContext
  if (!plan || !context || hasValidationError.value) return null
  const paramMap = Object.fromEntries(
    fieldViews.value.map((item) => [item.field.key, item.parsed]),
  )
  if (applyMode.value === 'fork') {
    const fromStep = plan.rerunFromStep ?? props.step.id
    const params = { from_step: fromStep, params: paramMap }
    return {
      request: {
        ...context,
        action: 'fork_candidate',
        params,
        targetWorkspace: candidateId.value.trim(),
      },
      action: {
        ...plan.action,
        id: 'fork_candidate',
        prefer_fork: true,
        rerun_from_step: fromStep,
        params,
      },
    }
  }
  const first = fieldViews.value[0]!
  const params = { key: first.field.key, value: first.parsed }
  return {
    request: {
      ...context,
      action: 'set_param',
      params,
    },
    action: {
      ...plan.action,
      id: 'set_param',
      prefer_fork: false,
      rerun_from_step: plan.rerunFromStep,
      params,
    },
  }
}

async function executeTransactionalRepair(
  request: WorkspaceRepairRequest,
  fallbackRerunStep: string | undefined,
  onPhase?: (phase: 'validating' | 'applying') => void,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const current = ++generation
  onPhase?.('validating')
  const api = getDesktopApi().diagnostics
  const preview = await api.previewWorkspaceRepair(request)
  if (current !== generation) return { ok: false, reason: '' }
  if (
    preview.availability !== 'available' ||
    preview.status !== 'planned' ||
    !preview.fingerprint
  ) {
    return {
      ok: false,
      reason:
        preview.reason ||
        label(
          'Configuration could not be validated.',
          '配置校验未通过，请检查取值后重试。',
        ),
    }
  }
  if (
    request.action === 'fork_candidate' &&
    preview.target_workspace &&
    preview.target_workspace.split(/[/\\]/).pop() !== request.targetWorkspace
  ) {
    return {
      ok: false,
      reason: label(
        'Unexpected fork target. No changes applied.',
        '派生目标不匹配，未执行更改。',
      ),
    }
  }
  onPhase?.('applying')
  const applied = await api.applyWorkspaceRepair({
    ...request,
    expectedFingerprint: preview.fingerprint,
  })
  if (current !== generation) return { ok: false, reason: '' }
  if (
    applied.availability !== 'available' ||
    (applied.status !== 'applied' && applied.status !== 'already_applied')
  ) {
    return {
      ok: false,
      reason:
        applied.reason ||
        label('Failed to save configuration.', '保存配置失败，请重试。'),
    }
  }
  const targetWorkspace =
    applied.target_workspace &&
    ![sourceWorkspaceId.value, props.repairContext?.workspacePath].includes(
      applied.target_workspace,
    )
      ? applied.target_workspace.split(/[/\\]/).pop()
      : undefined
  if (
    request.action === 'fork_candidate' &&
    (!targetWorkspace || targetWorkspace !== request.targetWorkspace)
  ) {
    return {
      ok: false,
      reason: label(
        'Unexpected fork target. Run stopped.',
        '派生目标不匹配，已停止重跑。',
      ),
    }
  }
  emit('repairedAndRun', {
    workspaceId: targetWorkspace,
    rerunFromStep:
      applied.rerun_from_step ?? preview.rerun_from_step ?? fallbackRerunStep,
    actionId: request.action,
  })
  return { ok: true }
}

async function forkRescue() {
  if (!rescue.value || !props.repairContext || props.busy || saving.value) return
  saving.value = true
  saveError.value = ''
  try {
    const result = await executeTransactionalRepair(
      {
        ...props.repairContext,
        action: 'fork_candidate',
        targetWorkspace: suggestCandidateWorkspaceId(
          sourceWorkspaceId.value,
          props.existingWorkspaceIds,
        ),
        params: {
          from_step: 'pre_floorplan',
          params: { 'floorplan.core_util': rescue.value.after },
        },
      },
      'pre_floorplan',
    )
    if (!result.ok) saveError.value = result.reason
  } catch (error) {
    saveError.value = String(error)
  } finally {
    saving.value = false
  }
}

async function saveAndRerun() {
  if (saving.value || props.busy || hasValidationError.value) return
  const built = buildRepairPayload()
  if (!built) return
  saving.value = true
  saveError.value = ''
  try {
    const res = await executeTransactionalRepair(
      built.request,
      configPlan.value?.rerunFromStep,
      (phase) => {
        savePhase.value = phase
      },
    )
    if (!res.ok && res.reason) saveError.value = res.reason
  } catch (error) {
    saveError.value = error instanceof Error ? error.message : String(error)
  } finally {
    saving.value = false
    savePhase.value = ''
  }
}

async function saveNoticeParamAndRerun(field: EditableRepairField, rerunFrom: string) {
  if (noticeSavingKey.value || props.busy || !props.repairContext) return
  const checked = validateField(field, noticeDrafts.value[field.key])
  if (checked.error) {
    noticeError.value = checked.error
    return
  }
  noticeSavingKey.value = field.key
  noticeError.value = ''
  try {
    const res = await executeTransactionalRepair(
      {
        ...props.repairContext,
        action: 'set_param',
        params: { key: field.key, value: checked.parsed },
      },
      rerunFrom,
    )
    if (!res.ok && res.reason) noticeError.value = res.reason
  } catch (error) {
    noticeError.value = error instanceof Error ? error.message : String(error)
  } finally {
    noticeSavingKey.value = ''
  }
}

function openPreviewDialog() {
  const built = buildRepairPayload()
  if (built) emit('previewRepair', built.action)
}

function knownAction(key?: string): key is FailureAction {
  return !!key && Object.keys(actionLabels).includes(key)
}

function actionJump(action: RemediationAction): DiagnosticJump {
  return {
    action,
    step: props.diagnosis?.causeStep ?? props.diagnosis?.step ?? props.step.id,
    facts: props.diagnosis?.facts,
  }
}

function primaryNonConfigActionLabel(action?: RemediationAction) {
  if (!props.diagnosis) return ''
  if (!action) return w(actionLabels[props.diagnosis.actionHint])
  if (knownAction(action.label_key)) return w(actionLabels[action.label_key])
  return jumpLabel(actionJump(action), label)
}

function activateAction(action?: RemediationAction) {
  const diag = props.diagnosis
  if (!diag) return
  if (!action) return emit('fix', diag.actionHint)
  if (
    (action.id === 'open_source' ||
      ['source_editor', 'location'].includes(action.ui_target ?? '')) &&
    diag.location
  ) {
    return emit('openSource', diag.location)
  }
  if (isWorkspaceRepairAction(action.id)) return emit('jump', actionJump(action))
  if (action.ui_target === 'agent') return emit('agent')
  if (
    action.ui_target === 'chip_viewer.macro_placement' ||
    action.id === 'open_macro_editor'
  ) {
    return emit('fix', 'open_macros')
  }
  if (
    [
      'chip_viewer.coords',
      'step_config',
      'resource_manager',
      'source_editor',
      'location',
    ].includes(action.ui_target ?? '')
  ) {
    return emit('jump', actionJump(action))
  }
  emit('fix', knownAction(action.ui_target) ? action.ui_target : diag.actionHint)
}

function activateReadinessDiagnostic(diag: DiagnosticRecord, action?: RemediationAction) {
  const resolved: RemediationAction = action ?? {
    id:
      diag.code === 'workspace.snapshot_drifted'
        ? 'refresh_workspace'
        : diag.code === 'step.upstream_artifact_missing' ||
            diag.code === 'step.upstream_invalid'
          ? 'rerun_step'
          : diag.code === 'workspace_path_whitespace'
            ? 'create_new_workspace'
            : 'open_config',
    tier: 'guided',
    label_key: '',
    label_fallback: '',
    rerun_from_step: diag.recovery_start_step ?? diag.cause_step,
  }
  const normalized =
    resolved.id === 'rerun_producer'
      ? {
          ...resolved,
          id: 'rerun_step',
          params: {
            step: resolved.rerun_from_step ?? diag.recovery_start_step ?? diag.cause_step,
            ...resolved.params,
          },
        }
      : resolved
  emit('jump', {
    action: normalized,
    step:
      normalized.rerun_from_step ??
      diag.recovery_start_step ??
      diag.cause_step ??
      props.step.id,
    facts: diag.facts,
  })
}

function noticeAction(notice: PersistedStepNotice) {
  if (
    notice.code === 'synthesis.blackbox_inferred' ||
    notice.code === 'cts.zero_clock_sinks' ||
    notice.code === 'sta.unconstrained_endpoints'
  ) {
    return {
      text: label('Open Design Configuration', '打开设计配置与约束'),
      run: () => emit('fix', 'open_config'),
    }
  }
  if (notice.code === 'check.zero_rules_loaded') {
    return {
      text: label('Check PDK in Resource Manager', '在资源管理器中检查 PDK'),
      run: () =>
        emit('jump', {
          action: {
            id: 'resource_manager',
            tier: 'guided',
            label_key: '',
            label_fallback: '',
            ui_target: 'resource_manager',
          },
          step: props.step.id,
        }),
    }
  }
  return {
    text: label('Configure Step Parameters', '前往调整步骤参数'),
    run: () => emit('params'),
  }
}

// Action buttons must not re-enable a stale patch which was withheld from the editor.
function visibleAction(action: RemediationAction) {
  if (action.id !== 'fork_candidate' && action.id !== 'set_param') return true
  const keys = Object.keys(extractActionParameters(action))
  return (
    keys.length > 0 &&
    keys.every(
      (key) => allowed.value(key) && key.split(':').at(-1) !== 'floorplan.core_util',
    )
  )
}
const visibleActions = computed(() =>
  (props.diagnosis?.actions ?? []).filter(visibleAction),
)
const primaryAction = computed(() => visibleActions.value[0])
const secondaryActions = computed(() =>
  visibleActions.value.slice(1).filter((action) => action.ui_target !== 'agent'),
)
const coordsAction = computed(() =>
  props.diagnosis?.actions.find((action) => action.ui_target === 'chip_viewer.coords'),
)
const isStaleOrMissingReport = computed(() =>
  Boolean(
    props.diagnosis?.code &&
    [
      'drc.report_stale',
      'lvs.report_stale',
      'drc.report_missing',
      'lvs.report_missing',
    ].includes(props.diagnosis.code),
  ),
)
const showAnalysisAction = computed(() =>
  Boolean(
    coordsAction.value ||
    props.diagnosis?.code === 'sta.timing_violation' ||
    props.diagnosis?.code === 'drc.violations_detected' ||
    props.diagnosis?.code === 'lvs.violations_detected',
  ),
)
const showCopilotAction = computed(() =>
  Boolean(
    props.diagnosis &&
    (props.diagnosis.confidence !== 'confirmed' ||
      props.diagnosis.actions.some(
        (action) => action.tier === 'decision' || action.ui_target === 'agent',
      )),
  ),
)

const noticeViews = computed(() =>
  (props.step.notices ?? []).map((notice) => {
    const plan = buildNoticeConfigPlan(
      notice,
      props.step.id,
      props.workspaceParams,
      allowed.value,
    )
    const field = plan?.fields[0]
    const validation = field
      ? validateField(field, noticeDrafts.value[field.key])
      : undefined
    return {
      notice,
      plan,
      field,
      validation,
      action: noticeAction(notice),
    }
  }),
)

const readinessItems = computed(() =>
  (props.readinessDiagnostics ?? []).map((item) => ({
    ...item,
    actions: item.actions?.filter(visibleAction),
  })),
)
const hasContent = computed(() =>
  Boolean(
    props.diagnosis ||
    props.blockedBy ||
    readinessItems.value.length ||
    noticeViews.value.length,
  ),
)
</script>

<template>
  <section
    v-if="hasContent"
    class="step-diagnostic-stack wb-stack"
    :aria-label="label('Step diagnosis and solution', '步骤问题诊断与解决方案')"
  >
    <article
      v-if="diagnosis"
      class="step-diag-card wb-stack"
      :data-tone="diagnosis.category === 'flow_gate' ? 'warn' : 'danger'"
      role="region"
    >
      <header class="wb-row step-diag-header">
        <span class="step-diag-title">
          <i
            :class="
              diagnosis.category === 'flow_gate'
                ? 'ri-pause-circle-fill wb-warn'
                : 'ri-error-warning-fill wb-bad'
            "
            aria-hidden="true"
          />
          <strong :class="diagnosis.category === 'flow_gate' ? 'wb-warn' : 'wb-bad'">
            {{ w(diagnosis.category) }}
          </strong>
        </span>
        <span class="wb-pill">{{
          diagnosis.confidence === 'unknown'
            ? label('Unknown confidence', '置信度未知')
            : w(diagnosis.confidence)
        }}</span>
        <code v-if="diagnosis.code" class="wb-pill font-mono-tech step-diag-code">{{
          diagnosis.code
        }}</code>
      </header>

      <div class="step-diag-section">
        <div class="step-diag-section-label">
          {{ label('Problem', '问题诊断') }}
        </div>
        <p class="step-diag-summary">{{ diagnosis.summary }}</p>
        <div v-if="diagnosis.factsChips?.length" class="wb-row step-diag-chips">
          <span
            v-for="chip in diagnosis.factsChips"
            :key="chip.label"
            class="wb-pill step-diag-chip tabular-nums"
          >
            <span class="wb-muted">{{ chip.label }}</span>
            <strong>{{ chip.value }}</strong>
          </span>
        </div>
        <details v-if="diagnosis.rawSummary" class="step-diag-raw">
          <summary>{{ label('Raw tool error', '查看原始工具报错') }}</summary>
          <pre class="wb-log font-mono-tech">{{ diagnosis.rawSummary }}</pre>
        </details>
      </div>

      <div class="step-diag-section step-diag-solution">
        <div class="step-diag-section-label">
          {{ label('Recommended Solution', '解决方案') }}
        </div>
        <p
          v-for="suggestion in diagnosis.suggestions"
          :key="suggestion"
          class="step-diag-suggestion"
        >
          {{ suggestion }}
        </p>

        <p
          v-if="fixedFrame && diagnosis.category === 'physical_capacity'"
          class="wb-warn"
        >
          {{
            label(
              'Fixed frame. Check area limits before changing utilization.',
              '固定外框不允许自动扩容，请先核对可用面积。',
            )
          }}
        </p>
        <section v-if="rescue && repairContext" class="tech-card wb-card wb-stack">
          <strong>floorplan.core_util {{ rescue.before }} → {{ rescue.after }}</strong>
          <p v-if="rescue.growth === null">
            {{
              label(
                'Baseline utilization unknown. Check available area and any fixed frame before forking. Clock settings are preserved.',
                '基线利用率未知，派生前请核对可用面积及固定外框。保留时钟约束。',
              )
            }}
          </p>
          <p v-else>
            {{
              label(
                `Estimated core area +${rescue.growth}%. A fixed frame may prevent expansion. Keeps baseline and clocks. Restarts from pre_floorplan.`,
                `核心面积需求约 +${rescue.growth}%。固定外框可能无法扩容，请核对尺寸。保留基线与时钟约束，从 pre_floorplan 重跑。`,
              )
            }}
          </p>
          <button class="wb-button" :disabled="saving || busy" @click="forkRescue">
            {{ label('Fork low-utilization rescue workspace', '派生低利用率救援工作区') }}
          </button>
          <p v-if="saveError" role="alert" class="wb-bad">{{ saveError }}</p>
        </section>
        <div v-if="configPlan && repairContext" class="step-repair-form wb-stack">
          <div v-for="item in fieldViews" :key="item.field.key" class="step-repair-field">
            <div class="wb-row step-repair-field-head">
              <label
                :for="`repair-param-${item.field.key}`"
                class="step-repair-field-title"
              >
                <strong>{{ item.meta.title }}</strong>
                <code class="wb-muted font-mono-tech">{{ item.field.key }}</code>
              </label>
              <span class="step-repair-ref tabular-nums">
                <span v-if="item.field.currentValue !== undefined" class="wb-muted">
                  {{ label('Current', '当前值') }}: {{ item.field.currentValue }}
                </span>
                <span class="step-repair-rec">
                  {{ label('Recommended', '推荐值') }}: {{ item.field.recommendedValue }}
                </span>
                <button
                  v-if="item.isModifiedFromRecommended"
                  type="button"
                  class="step-reset-rec"
                  :disabled="saving || busy"
                  @click="restoreRecommended(item.field)"
                >
                  {{ label('Reset', '恢复推荐') }}
                </button>
              </span>
            </div>
            <div class="wb-row step-repair-input-row">
              <input
                v-if="item.field.valueType === 'boolean'"
                :id="`repair-param-${item.field.key}`"
                type="checkbox"
                :checked="Boolean(draftValues[item.field.key])"
                :disabled="saving || busy"
                @change="updateFieldValue(item.field, $event)"
              />
              <input
                v-else
                :id="`repair-param-${item.field.key}`"
                class="wb-input step-repair-input tabular-nums"
                :type="
                  item.field.valueType === 'number' || item.field.valueType === 'integer'
                    ? 'number'
                    : 'text'
                "
                :min="item.meta.min"
                :max="item.meta.max"
                :step="item.meta.step ?? 'any'"
                :value="draftValues[item.field.key]"
                :disabled="saving || busy"
                @input="updateFieldValue(item.field, $event)"
              />
              <span v-if="item.meta.unit" class="wb-muted">{{ item.meta.unit }}</span>
              <span
                v-if="!item.error && !item.warning && item.meta.hint"
                class="step-repair-hint wb-muted"
              >
                {{ item.meta.hint }}
              </span>
            </div>
            <p v-if="item.error" class="step-repair-error" role="alert">
              {{ item.error }}
            </p>
            <p v-else-if="item.warning" class="step-repair-warning">
              <i class="ri-alert-line" aria-hidden="true" /> {{ item.warning }}
            </p>
          </div>

          <div class="step-repair-mode">
            <div
              v-if="canToggleInPlace"
              class="wb-row step-mode-options"
              role="radiogroup"
            >
              <label class="step-mode-radio">
                <input
                  v-model="applyMode"
                  type="radio"
                  value="fork"
                  :disabled="saving || busy"
                />
                <span>{{
                  label(
                    'New candidate workspace (Recommended)',
                    '派生新工作区（推荐，保留原现场）',
                  )
                }}</span>
              </label>
              <label class="step-mode-radio">
                <input
                  v-model="applyMode"
                  type="radio"
                  value="in_place"
                  :disabled="saving || busy"
                />
                <span>{{ label('Update current workspace', '直接修改当前工作区') }}</span>
              </label>
            </div>
            <div v-if="applyMode === 'fork'" class="wb-row step-candidate-row">
              <label for="step-repair-candidate-id" class="wb-muted">{{
                label('Candidate ID', '新工作区名称')
              }}</label>
              <input
                id="step-repair-candidate-id"
                v-model="candidateId"
                class="wb-input step-candidate-input font-mono-tech"
                type="text"
                :disabled="saving || busy"
              />
            </div>
            <p v-if="candidateError" class="step-repair-error" role="alert">
              {{ candidateError }}
            </p>
          </div>

          <div v-if="rerunFromStep" class="step-rerun-note">
            <i class="ri-restart-line" aria-hidden="true" />
            <span>
              {{
                rerunFromEarlier
                  ? label(
                      `Will rerun from earlier stage "${stepDisplayName(rerunFromStep)}" (completed earlier steps are preserved).`,
                      `保存后将从前置步骤「${stepDisplayName(rerunFromStep)}」开始重跑（更早已完成步骤将被保留）。`,
                    )
                  : label(
                      `Will rerun from "${stepDisplayName(rerunFromStep)}".`,
                      `保存后将从「${stepDisplayName(rerunFromStep)}」开始重跑。`,
                    )
              }}
            </span>
          </div>

          <p v-if="saveError && !rescue" class="step-repair-error" role="alert">
            {{ saveError }}
          </p>

          <div class="wb-row step-diag-actions">
            <button
              type="button"
              class="wb-button wb-primary"
              :disabled="saving || busy || hasValidationError"
              @click="saveAndRerun"
            >
              <i class="ri-play-circle-line" aria-hidden="true" />
              {{ saveButtonLabel }}
            </button>
            <button
              type="button"
              class="wb-button"
              :disabled="saving || busy || hasValidationError"
              @click="openPreviewDialog"
            >
              {{ label('Preview Diff', '查看变更预览') }}
            </button>
            <button
              v-if="coordsAction"
              type="button"
              class="wb-button"
              @click="activateAction(coordsAction)"
            >
              {{ label('Locate in Chip Viewer', '在版图视图中定位') }}
            </button>
            <button
              v-if="showAnalysisAction"
              type="button"
              class="wb-button"
              @click="emit('analysis')"
            >
              {{ label('Engineering Analysis', '查看工程分析') }}
            </button>
            <button type="button" class="wb-button" @click="emit('bundle')">
              {{ label('Export Bundle', '导出诊断包') }}
            </button>
            <button
              v-if="showCopilotAction"
              type="button"
              class="wb-button"
              @click="emit('agent')"
            >
              {{ label('Ask Copilot', '交给 Copilot 排查') }}
            </button>
          </div>
        </div>

        <div v-else class="wb-row step-diag-actions">
          <button
            v-if="isStaleOrMissingReport"
            type="button"
            class="wb-button wb-primary"
            :disabled="busy"
            @click="emit('forceRerun')"
          >
            <i class="ri-restart-line" aria-hidden="true" />
            {{ label('Force Rerun Step', '一键强制重跑当前步骤') }}
          </button>
          <button
            v-if="diagnosis.location"
            type="button"
            class="wb-button wb-primary font-mono-tech"
            @click="emit('openSource', diagnosis.location)"
          >
            {{ openSourceLabel(`${diagnosis.location.file}:${diagnosis.location.line}`) }}
          </button>
          <button
            v-if="primaryAction && !isStaleOrMissingReport"
            type="button"
            class="wb-button"
            :class="{ 'wb-primary': !diagnosis.location }"
            :disabled="busy && isWorkspaceRepairAction(primaryAction.id)"
            @click="activateAction(primaryAction)"
          >
            {{ primaryNonConfigActionLabel(primaryAction) }}
          </button>
          <button
            v-for="action in secondaryActions"
            :key="action.id"
            type="button"
            class="wb-button"
            :disabled="busy && isWorkspaceRepairAction(action.id)"
            @click="activateAction(action)"
          >
            {{ primaryNonConfigActionLabel(action) }}
          </button>
          <button
            v-if="showAnalysisAction"
            type="button"
            class="wb-button"
            @click="emit('analysis')"
          >
            {{ label('Engineering Analysis', '工程分析') }}
          </button>
          <button type="button" class="wb-button" @click="emit('bundle')">
            {{ label('Export Bundle', '导出诊断包') }}
          </button>
          <button
            v-if="showCopilotAction"
            type="button"
            class="wb-button"
            @click="emit('agent')"
          >
            {{ label('Ask Copilot', '交给 Copilot 排查') }}
          </button>
        </div>
      </div>
    </article>

    <article
      v-else-if="blockedBy"
      class="step-diag-card wb-stack"
      data-tone="blocked"
      role="region"
    >
      <header class="wb-row step-diag-header">
        <span class="step-diag-title">
          <i class="ri-lock-2-line wb-warn" aria-hidden="true" />
          <strong>{{
            blockedBy.checklist
              ? label(
                  `Blocked by ${blockedBy.label} checklist`,
                  `被 ${blockedBy.label} 检查清单阻塞`,
                )
              : label('Blocked by Upstream Failure', '被上游失败步骤阻塞')
          }}</strong>
        </span>
        <span class="wb-pill">{{ blockedBy.label }}</span>
      </header>
      <p class="step-diag-summary">
        {{
          blockedBy.checklist
            ? label(
                'Resolve the upstream checklist failures before running Harden.',
                '请先解决上游检查清单失败项，再运行 Harden。',
              )
            : label(
                `Upstream step "${blockedBy.label}" did not complete, so this step has not run yet.`,
                `上游步骤「${blockedBy.label}」执行失败，导致本步骤尚未运行。`,
              )
        }}
      </p>
      <p v-if="blockedBy.diagnosis?.summary" class="wb-muted step-diag-suggestion">
        {{ label('Root cause', '根因') }}: {{ runtimeText(blockedBy.diagnosis.summary) }}
      </p>
      <div class="wb-row step-diag-actions">
        <button
          type="button"
          class="wb-button wb-primary"
          @click="emit('selectStep', blockedBy.stepId)"
        >
          {{
            label(
              `Inspect Root Cause (${blockedBy.label})`,
              `前往查看与修复根因 (${blockedBy.label})`,
            )
          }}
        </button>
      </div>
    </article>

    <article
      v-for="item in readinessItems"
      :key="item.id"
      class="step-diag-card wb-stack"
      :data-tone="item.severity === 'blocker' ? 'danger' : 'warn'"
      role="status"
    >
      <header class="wb-row step-diag-header">
        <span class="step-diag-title">
          <i
            :class="
              item.severity === 'blocker'
                ? 'ri-error-warning-fill wb-bad'
                : 'ri-alert-fill wb-warn'
            "
            aria-hidden="true"
          />
          <strong :class="item.severity === 'blocker' ? 'wb-bad' : 'wb-warn'">
            {{
              item.severity === 'blocker'
                ? label('Readiness Blocker', '运行前就绪阻塞')
                : label('Readiness Warning', '运行前就绪警告')
            }}
          </strong>
        </span>
        <code class="wb-pill font-mono-tech step-diag-code">{{ item.code }}</code>
      </header>
      <p class="step-diag-summary">
        {{ localizeReadinessSummary(item.code, item.summary, item.facts, label) }}
      </p>
      <div class="wb-row step-diag-actions">
        <button
          v-for="action in item.actions?.length ? item.actions : [undefined]"
          :key="action?.id ?? item.code"
          type="button"
          class="wb-button wb-primary"
          :disabled="busy && Boolean(action && isWorkspaceRepairAction(action.id))"
          @click="activateReadinessDiagnostic(item, action)"
        >
          {{
            action
              ? jumpLabel(
                  {
                    action:
                      action.id === 'rerun_producer'
                        ? { ...action, id: 'rerun_step' }
                        : action,
                    step:
                      action.rerun_from_step ??
                      item.recovery_start_step ??
                      item.cause_step,
                    facts: item.facts,
                  },
                  label,
                )
              : label('Fix Issue', '前往修复')
          }}
        </button>
      </div>
    </article>

    <article
      v-for="(item, index) in noticeViews"
      :key="`${item.notice.code}:${index}`"
      class="step-diag-card wb-stack"
      data-tone="warn"
      role="status"
    >
      <header class="wb-row step-diag-header">
        <span class="step-diag-title">
          <i class="ri-alert-fill wb-warn" aria-hidden="true" />
          <strong class="wb-warn">{{ label('Step Warning', '步骤运行提示') }}</strong>
        </span>
        <code v-if="item.notice.param" class="wb-pill font-mono-tech">{{
          item.notice.param
        }}</code>
      </header>
      <p class="step-diag-summary">{{ localizeStepNotice(item.notice, label) }}</p>

      <div
        v-if="item.field && item.validation && repairContext"
        class="step-repair-form wb-stack"
      >
        <div class="wb-row step-repair-field-head">
          <label :for="`notice-param-${item.field.key}`" class="step-repair-field-title">
            <strong>{{ item.validation.meta.title }}</strong>
            <code class="wb-muted font-mono-tech">{{ item.field.key }}</code>
          </label>
          <span class="step-repair-ref tabular-nums">
            <span v-if="item.field.currentValue !== undefined" class="wb-muted">
              {{ label('Current', '当前值') }}: {{ item.field.currentValue }}
            </span>
            <span class="step-repair-rec">
              {{ label('Recommended', '推荐值') }}: {{ item.field.recommendedValue }}
            </span>
          </span>
        </div>
        <div class="wb-row step-repair-input-row">
          <input
            :id="`notice-param-${item.field.key}`"
            class="wb-input step-repair-input tabular-nums"
            type="number"
            :min="item.validation.meta.min"
            :max="item.validation.meta.max"
            :step="item.validation.meta.step ?? 'any'"
            :value="noticeDrafts[item.field.key]"
            :disabled="Boolean(noticeSavingKey) || busy"
            @input="
              noticeDrafts = {
                ...noticeDrafts,
                [item.field.key]: ($event.target as HTMLInputElement).value,
              }
            "
          />
          <button
            type="button"
            class="wb-button wb-primary"
            :disabled="Boolean(noticeSavingKey) || busy || Boolean(item.validation.error)"
            @click="
              saveNoticeParamAndRerun(item.field, item.plan?.rerunFromStep ?? step.id)
            "
          >
            {{
              noticeSavingKey === item.field.key
                ? label('Saving…', '保存中…')
                : label(
                    `Save & Rerun from ${stepShortLabel(item.plan?.rerunFromStep ?? step.id)}`,
                    `一键保存并从 ${stepShortLabel(item.plan?.rerunFromStep ?? step.id)} 重跑`,
                  )
            }}
          </button>
          <button type="button" class="wb-button" @click="item.action.run()">
            {{ item.action.text }}
          </button>
        </div>
        <p
          v-if="item.validation.error || noticeError"
          class="step-repair-error"
          role="alert"
        >
          {{ item.validation.error || noticeError }}
        </p>
      </div>

      <div v-else class="wb-row step-diag-actions">
        <button type="button" class="wb-button" @click="item.action.run()">
          {{ item.action.text }}
        </button>
      </div>
    </article>
  </section>
</template>

<style scoped>
.step-diagnostic-stack {
  gap: 6px;
}
.step-diag-card {
  gap: 6px;
  padding: 8px 10px;
  border: 1px solid var(--border-color);
  border-inline-start-width: 3px;
  border-radius: 6px;
  background: var(--bg-secondary);
}
.step-diag-card[data-tone='danger'] {
  border-inline-start-color: var(--error-color);
}
.step-diag-card[data-tone='warn'] {
  border-inline-start-color: var(--warning-color);
}
.step-diag-card[data-tone='blocked'] {
  border-inline-start-color: var(--text-secondary);
}
.step-diag-header {
  gap: 5px;
}
.step-diag-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 13px;
}
.step-diag-code {
  color: var(--text-secondary);
  font-size: 10.5px;
}
.step-diag-section {
  display: grid;
  gap: 4px;
}
.step-diag-solution {
  padding-top: 6px;
  border-top: 1px solid var(--border-subtle);
}
.step-diag-section-label {
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  color: var(--text-secondary);
}
.step-diag-summary,
.step-diag-suggestion {
  margin: 0;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.step-diag-chips {
  gap: 5px;
}
.step-diag-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: var(--bg-primary);
}
.step-diag-raw summary {
  cursor: pointer;
  color: var(--text-secondary);
  font-size: 11px;
}
.step-diag-raw pre {
  margin-top: 4px;
  max-height: 100px;
  font-size: 11px;
}
.step-repair-form {
  gap: 6px;
  margin-top: 1px;
  padding: 7px 9px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-primary);
}
.step-repair-field {
  display: grid;
  gap: 4px;
}
.step-repair-field-head {
  justify-content: space-between;
  align-items: baseline;
  gap: 6px;
}
.step-repair-field-title {
  display: inline-flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
}
.step-repair-field-title code {
  font-size: 11px;
}
.step-repair-ref {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11px;
}
.step-repair-rec {
  color: var(--accent-ink);
  font-weight: 600;
}
.step-reset-rec {
  border: 0;
  padding: 0 2px;
  background: transparent;
  color: var(--accent-ink);
  font-size: 11px;
  text-decoration: underline;
  cursor: pointer;
}
.step-reset-rec:disabled {
  opacity: 0.5;
  cursor: default;
}
.step-repair-input-row {
  gap: 6px;
  align-items: center;
}
.step-repair-input {
  width: 96px;
  flex: none;
  background: var(--bg-primary);
}
.step-repair-hint {
  flex: 1 1 180px;
  min-width: 0;
}
.step-repair-hint,
.step-repair-warning,
.step-repair-error {
  margin: 0;
  font-size: 11px;
  line-height: 1.35;
}
.step-repair-warning {
  color: var(--warning-color);
}
.step-repair-error {
  color: var(--error-color);
}
.step-repair-mode {
  display: grid;
  gap: 5px;
  padding-top: 5px;
  border-top: 1px solid var(--border-subtle);
}
.step-mode-options {
  gap: 10px;
}
.step-mode-radio {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  cursor: pointer;
}
.step-candidate-row {
  gap: 6px;
}
.step-candidate-input {
  flex: 1 1 160px;
  min-width: 0;
  background: var(--bg-primary);
}
.step-rerun-note {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  padding: 5px 8px;
  border-radius: 5px;
  background: var(--accent-soft);
  color: var(--text-primary);
  font-size: 11.5px;
  line-height: 1.35;
}
.step-rerun-note i {
  margin-top: 1px;
  color: var(--accent-ink);
}
.step-diag-actions {
  gap: 6px;
  padding-top: 2px;
}
.step-diag-actions .wb-button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
</style>
