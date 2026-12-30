<script setup lang="ts">
import { computed, ref, shallowRef, watch, onScopeDispose } from 'vue'
import Dialog from 'primevue/dialog'
import {
  validRepairWorkspaceId,
  type WorkspaceDiagnosticInput,
  type WorkspaceRepairChange,
  type WorkspaceRepairResult,
  type RemediationAction,
} from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'
import { useWorkbenchI18n } from './workbenchV2I18n'
import { jumpLabel } from './diagnosticActions'
import {
  extractActionParameters,
  repairParameterMeta,
  stepDisplayName,
  suggestCandidateWorkspaceId,
} from './diagnosticCopy'
import type { RepairAndRunPayload } from './StepDiagnosticPanel.vue'
import { copyText } from './workbenchExport'

const props = defineProps<{
  context: WorkspaceDiagnosticInput
  action: RemediationAction
  existingWorkspaceIds?: string[]
}>()
const emit = defineEmits<{
  close: []
  repaired: []
  openWorkspace: [id: string]
  repairedAndRun: [payload: RepairAndRunPayload]
}>()

const { label, w } = useWorkbenchI18n()

const fork = computed(
  () =>
    props.action.id === 'fork_candidate' ||
    props.action.prefer_fork ||
    props.action.params?.prefer_fork === true,
)
const sourceId = computed(
  () =>
    props.context.workspaceId ??
    props.context.workspacePath.split(/[/\\]/).pop() ??
    'workspace',
)
const target = ref(
  suggestCandidateWorkspaceId(sourceId.value, props.existingWorkspaceIds),
)

const initialEditableParams = computed(() => {
  const raw = extractActionParameters(props.action)
  return Object.fromEntries(
    Object.entries(raw).filter(([, value]) => {
      const kind = typeof value
      return kind === 'number' || kind === 'string' || kind === 'boolean'
    }),
  )
})
const editableKeys = computed(() => Object.keys(initialEditableParams.value))
const paramDraft = ref<Record<string, unknown>>({ ...initialEditableParams.value })

watch(
  () => [props.action, props.context.workspacePath],
  () => {
    target.value = suggestCandidateWorkspaceId(sourceId.value, props.existingWorkspaceIds)
    paramDraft.value = { ...initialEditableParams.value }
  },
)

const parsedParams = computed(() => {
  const values: Record<string, unknown> = {}
  const errors: Record<string, string> = {}
  for (const key of editableKeys.value) {
    const initial = initialEditableParams.value[key]
    const raw = paramDraft.value[key]
    const meta = repairParameterMeta(key, label)
    if (
      typeof initial === 'number' ||
      meta.type === 'number' ||
      meta.type === 'integer'
    ) {
      const n =
        typeof raw === 'number'
          ? raw
          : typeof raw === 'string' && raw.trim()
            ? Number(raw)
            : Number.NaN
      if (!Number.isFinite(n)) {
        errors[key] = label('Enter a valid number.', '请输入有效数字。')
      } else if (meta.type === 'integer' && !Number.isInteger(n)) {
        errors[key] = label('Enter an integer value.', '请输入整数。')
      } else if (meta.min !== undefined && n < meta.min) {
        errors[key] = label(`Value must be ≥ ${meta.min}.`, `取值不能小于 ${meta.min}。`)
      } else if (meta.max !== undefined && n > meta.max) {
        errors[key] = label(`Value must be ≤ ${meta.max}.`, `取值不能大于 ${meta.max}。`)
      } else {
        values[key] = n
      }
    } else if (typeof initial === 'boolean') {
      values[key] = Boolean(raw)
    } else if (typeof raw === 'string' && raw.trim()) {
      values[key] = raw.trim()
    } else {
      errors[key] = label('Value cannot be empty.', '取值不能为空。')
    }
  }
  return { values, errors }
})

const valid = computed(
  () =>
    Object.keys(parsedParams.value.errors).length === 0 &&
    (!fork.value ||
      (validRepairWorkspaceId(target.value) && target.value !== sourceId.value)),
)

const result = shallowRef<WorkspaceRepairResult>()
const plan = computed(() =>
  result.value?.availability === 'available' ? result.value : undefined,
)
const busy = ref<'preview' | 'apply'>()
const error = ref('')
const feedback = ref('')
let generation = 0
onScopeDispose(() => {
  ++generation
})

const effectiveParams = computed(() => {
  if (!props.action.params) return undefined
  const base = JSON.parse(JSON.stringify(props.action.params)) as Record<string, unknown>
  if (!editableKeys.value.length) return base
  if (props.action.id === 'set_param' && typeof base.key === 'string') {
    if (base.key in parsedParams.value.values) {
      base.value = parsedParams.value.values[base.key]
    }
    return base
  }
  if (props.action.id === 'fork_candidate') {
    // Normalize legacy flat actions without retaining duplicate outer settings.
    return {
      from_step: base.from_step ?? base.step ?? props.action.rerun_from_step,
      params: { ...extractActionParameters(props.action), ...parsedParams.value.values },
    }
  }
  return base
})

const request = computed(() => ({
  ...props.context,
  action: props.action.id,
  params: effectiveParams.value,
  targetWorkspace: fork.value ? target.value : undefined,
}))

const effectiveRerunStep = computed(
  () =>
    plan.value?.rerun_from_step ??
    props.action.rerun_from_step ??
    (typeof props.action.params?.from_step === 'string'
      ? props.action.params.from_step
      : undefined) ??
    (typeof props.action.params?.step === 'string'
      ? props.action.params.step
      : undefined),
)

const canRerun = computed(() =>
  Boolean(effectiveRerunStep.value || props.action.id === 'rerun_step'),
)

function beginRequest(apply: boolean) {
  ++generation
  result.value = undefined
  error.value = ''
  feedback.value = ''
  busy.value = valid.value ? (apply ? 'apply' : 'preview') : undefined
}

function run(apply = false, autoRerun = false) {
  if (busy.value) return
  const fingerprint = plan.value?.fingerprint
  if (apply && (plan.value?.status !== 'planned' || !fingerprint)) return
  const plannedRerunStep = effectiveRerunStep.value
  beginRequest(apply)
  if (valid.value)
    void dispatch(generation, apply, autoRerun, fingerprint, plannedRerunStep)
}

async function dispatch(
  current: number,
  apply = false,
  autoRerun = false,
  fingerprint?: string,
  plannedRerunStep?: string,
) {
  try {
    const api = getDesktopApi().diagnostics
    const next = apply
      ? await api.applyWorkspaceRepair({
          ...request.value,
          expectedFingerprint: fingerprint,
        })
      : await api.previewWorkspaceRepair(request.value)
    if (current !== generation) return
    result.value = next
    if (
      apply &&
      next.availability === 'available' &&
      (next.status === 'applied' || next.status === 'already_applied')
    ) {
      if (autoRerun) {
        const createdWorkspaceId =
          next.target_workspace &&
          ![sourceId.value, props.context.workspacePath].includes(next.target_workspace)
            ? next.target_workspace.split(/[/\\]/).pop()
            : undefined
        emit('repairedAndRun', {
          workspaceId: createdWorkspaceId,
          rerunFromStep: next.rerun_from_step ?? plannedRerunStep,
          actionId: props.action.id,
        })
      } else {
        emit('repaired')
      }
    }
  } catch (e) {
    if (current === generation) error.value = e instanceof Error ? e.message : String(e)
  } finally {
    if (current === generation) busy.value = undefined
  }
}

watch(
  request,
  (_, previous, onCleanup) => {
    if (busy.value === 'apply') return
    beginRequest(false)
    if (!valid.value) return
    const current = generation
    if (!previous) {
      void dispatch(current)
      return
    }
    const timer = setTimeout(() => void dispatch(current), 200)
    onCleanup(() => clearTimeout(timer))
  },
  { immediate: true, flush: 'sync' },
)

const newId = computed(() =>
  plan.value?.status === 'applied' &&
  plan.value.target_workspace &&
  ![sourceId.value, props.context.workspacePath].includes(plan.value.target_workspace)
    ? plan.value.target_workspace.split(/[/\\]/).pop()
    : undefined,
)
const command = computed(
  () =>
    plan.value?.command ??
    (result.value?.availability === 'unavailable'
      ? (props.action.cli_command ?? result.value.cli_command)
      : undefined),
)
async function copyCommand() {
  feedback.value = w((await copyText(command.value ?? '')) ? 'copied' : 'copyFailed')
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function isForkCreationRow(change: WorkspaceRepairChange) {
  return (
    change.scope === 'project' &&
    change.before === null &&
    isRecord(change.after) &&
    typeof change.after.source === 'string'
  )
}

function formatChangeTarget(change: WorkspaceRepairChange) {
  if (isForkCreationRow(change)) {
    return `${label('New workspace', '新建工作区')} · ${change.target}`
  }
  const meta = repairParameterMeta(change.target, label)
  return meta.title !== change.target ? `${meta.title} (${change.target})` : change.target
}

function formatChangeBefore(change: WorkspaceRepairChange) {
  if (change.before === undefined || change.before === null) return '—'
  return JSON.stringify(change.before)
}

function formatChangeAfter(change: WorkspaceRepairChange) {
  if (change.change) return change.change
  if (isForkCreationRow(change) && isRecord(change.after)) {
    return label(`Forked from ${change.after.source}`, `基于 ${change.after.source} 派生`)
  }
  return change.after === undefined ? '—' : JSON.stringify(change.after)
}

function updateEditableParam(key: string, event: Event) {
  const input = event.target as HTMLInputElement
  const initial = initialEditableParams.value[key]
  paramDraft.value = {
    ...paramDraft.value,
    [key]: typeof initial === 'boolean' ? input.checked : input.value,
  }
}
</script>

<template>
  <Dialog
    visible
    modal
    :closable="busy !== 'apply'"
    :close-on-escape="busy !== 'apply'"
    :header="jumpLabel({ action, step: action.rerun_from_step }, label)"
    :style="{ width: 'min(42rem,94vw)' }"
    @update:visible="emit('close')"
  >
    <section class="wb-stack repair-dialog-body">
      <div class="wb-row">
        <span class="wb-pill">{{
          fork
            ? label('Fork Candidate', '候选工作区')
            : action.tier === 'auto'
              ? label('Auto', '自动')
              : label('Guided', '引导')
        }}</span>
        <span v-if="effectiveRerunStep" class="wb-pill">
          {{ label('Rerun from', '重跑起点') }}: {{ stepDisplayName(effectiveRerunStep) }}
        </span>
      </div>

      <label v-if="fork" class="repair-field">
        <span class="repair-field-label">{{
          label('New workspace', '新工作区名称')
        }}</span>
        <input
          v-model="target"
          class="wb-input font-mono-tech"
          :disabled="busy === 'apply' || plan?.status === 'applied'"
        />
        <small class="wb-muted">{{
          label(
            'Changes apply to the new workspace only.',
            '更改仅应用于新工作区，原工作区保持不变。',
          )
        }}</small>
      </label>

      <div v-if="editableKeys.length" class="repair-params wb-stack">
        <div v-for="key in editableKeys" :key="key" class="repair-param-row">
          <div class="wb-row repair-param-head">
            <label :for="`dialog-param-${key}`" class="repair-field-label">
              <strong>{{ repairParameterMeta(key, label).title }}</strong>
              <code class="wb-muted font-mono-tech">{{ key }}</code>
            </label>
            <span
              v-if="
                String(paramDraft[key] ?? '') !== String(initialEditableParams[key] ?? '')
              "
              class="wb-muted tabular-nums"
            >
              {{ label('Suggested', '初始建议') }}: {{ initialEditableParams[key] }}
            </span>
          </div>
          <input
            v-if="typeof initialEditableParams[key] === 'boolean'"
            :id="`dialog-param-${key}`"
            type="checkbox"
            :checked="Boolean(paramDraft[key])"
            :disabled="busy === 'apply' || plan?.status === 'applied'"
            @change="updateEditableParam(key, $event)"
          />
          <input
            v-else
            :id="`dialog-param-${key}`"
            class="wb-input repair-param-input tabular-nums"
            :type="typeof initialEditableParams[key] === 'number' ? 'number' : 'text'"
            :min="repairParameterMeta(key, label).min"
            :max="repairParameterMeta(key, label).max"
            :step="repairParameterMeta(key, label).step ?? 'any'"
            :value="paramDraft[key]"
            :disabled="busy === 'apply' || plan?.status === 'applied'"
            @input="updateEditableParam(key, $event)"
          />
          <p v-if="parsedParams.errors[key]" class="wb-bad" role="alert">
            {{ parsedParams.errors[key] }}
          </p>
        </div>
      </div>

      <p
        v-if="fork && (!validRepairWorkspaceId(target) || target === sourceId)"
        class="wb-bad"
        role="alert"
      >
        {{
          label('Enter a different, valid workspace ID.', '请输入有效且不同的工作区 ID。')
        }}
      </p>
      <p v-if="busy" role="status" class="wb-muted">
        {{
          busy === 'preview'
            ? label('Loading preview…', '正在加载变更预览…')
            : label('Applying repair…', '正在执行修复…')
        }}
      </p>

      <table v-if="result?.changes.length">
        <thead>
          <tr>
            <th>{{ label('Target', '目标') }}</th>
            <th>{{ label('Before', '更改前') }}</th>
            <th>{{ label('After', '更改后') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(change, i) in result.changes" :key="i">
            <td>{{ formatChangeTarget(change) }}</td>
            <td class="tabular-nums">{{ formatChangeBefore(change) }}</td>
            <td class="tabular-nums">{{ formatChangeAfter(change) }}</td>
          </tr>
        </tbody>
      </table>

      <div v-if="result?.invalidates_steps.length" class="repair-invalidates">
        <details v-if="result.invalidates_steps.length > 5">
          <summary class="wb-muted">
            {{
              label(
                `Will rerun ${result.invalidates_steps.length} downstream steps from ${stepDisplayName(result.invalidates_steps[0])}`,
                `将从「${stepDisplayName(result.invalidates_steps[0])}」起重新运行后续 ${result.invalidates_steps.length} 个步骤（更早已完成步骤将被保留）`,
              )
            }}
          </summary>
          <div class="wb-row repair-step-pills">
            <span v-for="step in result.invalidates_steps" :key="step" class="wb-pill">{{
              step
            }}</span>
          </div>
        </details>
        <div v-else class="wb-row">
          <span class="wb-muted">{{ label('Invalidates', '将失效步骤') }}</span>
          <span v-for="step in result.invalidates_steps" :key="step" class="wb-pill">{{
            step
          }}</span>
        </div>
      </div>

      <p v-for="warning in result?.warnings" :key="warning" class="wb-warn">
        {{ warning }}
      </p>
      <p v-if="plan?.status === 'already_applied'" class="wb-good">
        {{ label('Repair already applied.', '此修复已执行。') }}
      </p>
      <p v-if="plan?.status === 'applied'" class="wb-good">
        {{ label('Repair applied.', '修复已执行。') }}
      </p>
      <div v-if="plan?.verification" role="status">
        <p v-if="plan.verification.blocker_resolved" class="wb-good">
          {{ label('Original blocker resolved', '原阻塞已解决') }}
        </p>
        {{
          label(
            plan.verification.remaining_blockers + ' remaining blockers',
            '剩余 ' + plan.verification.remaining_blockers + ' 项阻塞',
          )
        }}
      </div>
      <p v-if="plan?.status === 'rejected'" class="wb-bad">
        {{
          label('Repair rejected. Review a fresh preview.', '修复被拒绝，请重新预览。')
        }}
      </p>
      <p v-if="plan?.status === 'failed'" class="wb-bad">
        {{ label('Repair failed.', '修复失败。') }}
      </p>
      <p v-if="result?.availability === 'unavailable'" class="wb-warn">
        {{ label('Repair unavailable.', '修复暂不可用。') }}
      </p>
      <p v-if="error || result?.reason" role="status">{{ error || result?.reason }}</p>
      <div v-if="command" class="wb-row">
        <code>{{ command }}</code>
        <button type="button" class="wb-button" @click="copyCommand">
          {{ label('Copy command', '复制命令') }}
        </button>
        {{ feedback }}
      </div>
    </section>
    <template #footer>
      <template v-if="plan?.status === 'planned'">
        <button
          v-if="canRerun"
          type="button"
          class="wb-button"
          data-repair-action="apply-only"
          :disabled="!!busy || !plan.fingerprint"
          @click="run(true, false)"
        >
          {{ label('Apply Only', '仅修复不运行') }}
        </button>
        <button
          type="button"
          class="wb-button wb-primary"
          :data-repair-action="canRerun ? 'apply-and-rerun' : 'apply'"
          :disabled="!!busy || !plan.fingerprint"
          @click="run(true, canRerun)"
        >
          {{
            canRerun
              ? label('Apply & Rerun', '确认修复并立即重跑')
              : label('Apply', '确认执行')
          }}
        </button>
      </template>
      <template v-if="newId">
        <button
          type="button"
          class="wb-button"
          data-repair-action="open-workspace"
          @click="emit('openWorkspace', newId)"
        >
          {{ label('Open New Workspace', '打开新工作区') }}
        </button>
        <button
          v-if="canRerun"
          type="button"
          class="wb-button wb-primary"
          data-repair-action="open-and-rerun"
          @click="
            emit('repairedAndRun', {
              workspaceId: newId,
              rerunFromStep: effectiveRerunStep,
              actionId: action.id,
            })
          "
        >
          {{ label('Open & Rerun', '打开并重跑') }}
        </button>
      </template>
      <button
        v-if="
          valid &&
          !busy &&
          !['planned', 'applied', 'already_applied'].includes(plan?.status ?? '')
        "
        type="button"
        class="wb-button"
        @click="run()"
      >
        {{ label('Re-preview', '重新预览') }}
      </button>
    </template>
  </Dialog>
</template>

<style scoped>
.repair-dialog-body {
  gap: 10px;
}
.repair-field {
  display: grid;
  gap: 5px;
}
.repair-field-label {
  display: inline-flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  font-weight: 600;
}
.repair-params {
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-secondary);
}
.repair-param-row {
  display: grid;
  gap: 4px;
}
.repair-param-head {
  justify-content: space-between;
}
.repair-param-input {
  width: 140px;
  background: var(--bg-primary);
}
.repair-invalidates summary {
  cursor: pointer;
  font-size: 12px;
}
.repair-step-pills {
  margin-top: 6px;
}
table {
  width: 100%;
  border-collapse: collapse;
  text-align: start;
}
th,
td {
  text-align: start;
  padding: 0.45rem 0.5rem;
  overflow-wrap: anywhere;
  border-bottom: 1px solid var(--border-color);
}
small {
  display: block;
}
</style>
