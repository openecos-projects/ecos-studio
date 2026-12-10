<script setup lang="ts">
import { computed, ref, shallowRef, watch, onScopeDispose } from 'vue'
import Dialog from 'primevue/dialog'
import {
  validRepairWorkspaceId,
  type WorkspaceDiagnosticInput,
  type WorkspaceRepairResult,
  type RemediationAction,
} from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'
import { useWorkbenchI18n } from './workbenchV2I18n'
import { jumpLabel } from './diagnosticActions'
import { copyText } from './workbenchExport'
const props = defineProps<{
  context: WorkspaceDiagnosticInput
  action: RemediationAction
}>()
const emit = defineEmits<{ close: []; repaired: []; openWorkspace: [id: string] }>()
const { label, w } = useWorkbenchI18n()
const fork = computed(
  () =>
    props.action.id === 'fork_candidate' ||
    props.action.prefer_fork ||
    props.action.params?.prefer_fork === true,
)
const sourceId = computed(
  () => props.context.workspaceId ?? props.context.workspacePath.split(/[/\\]/).pop(),
)
const target = ref(sourceId.value + '_fix')
const valid = computed(
  () =>
    !fork.value ||
    (validRepairWorkspaceId(target.value) && target.value !== sourceId.value),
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
const request = computed(() => ({
  ...props.context,
  action: props.action.id,
  params: props.action.params && JSON.parse(JSON.stringify(props.action.params)),
  targetWorkspace: fork.value ? target.value : undefined,
}))
async function run(apply = false) {
  if (busy.value === 'apply') return
  const fingerprint = plan.value?.fingerprint
  if (apply && (busy.value || plan.value?.status !== 'planned' || !fingerprint)) return
  const current = ++generation
  result.value = undefined
  error.value = ''
  feedback.value = ''
  busy.value = undefined
  if (!valid.value) return
  busy.value = apply ? 'apply' : 'preview'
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
    )
      emit('repaired')
  } catch (e) {
    if (current === generation) error.value = e instanceof Error ? e.message : String(e)
  } finally {
    if (current === generation) busy.value = undefined
  }
}
watch(request, () => void run(), { immediate: true, flush: 'sync' })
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
const format = (v: unknown) => (v === undefined ? '—' : JSON.stringify(v))
</script>
<template>
  <Dialog
    visible
    modal
    :closable="busy !== 'apply'"
    :close-on-escape="busy !== 'apply'"
    :header="jumpLabel({ action, step: action.rerun_from_step }, label)"
    :style="{ width: 'min(40rem,94vw)' }"
    @update:visible="emit('close')"
  >
    <section class="wb-stack">
      <span class="wb-pill">{{
        fork
          ? label('Fork Candidate', '候选工作区')
          : action.tier === 'auto'
            ? label('Auto', '自动')
            : label('Guided', '引导')
      }}</span>
      <label v-if="fork"
        >{{ label('New workspace', '新工作区') }}
        <input
          v-model="target"
          :disabled="busy === 'apply' || plan?.status === 'applied'"
        />
        <small>{{
          label('Changes apply to the new workspace only.', '更改仅应用于新工作区。')
        }}</small></label
      >
      <p v-if="!valid" role="alert">
        {{
          label('Enter a different, valid workspace ID.', '请输入有效且不同的工作区 ID。')
        }}
      </p>
      <p v-if="busy" role="status">
        {{
          busy === 'preview'
            ? label('Loading preview…', '正在加载预览…')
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
            <td>{{ change.target }}</td>
            <td>{{ format(change.before) }}</td>
            <td>{{ change.change ?? format(change.after) }}</td>
          </tr>
        </tbody>
      </table>
      <div v-if="result?.invalidates_steps.length" class="wb-row">
        {{ label('Invalidates', '将失效') }}
        <span v-for="step in result.invalidates_steps" :key="step" class="wb-pill">{{
          step
        }}</span>
      </div>
      <div v-if="plan?.rerun_from_step">
        {{ label('Rerun from', '重跑起点') }}
        <span class="wb-pill">{{ plan.rerun_from_step }}</span>
      </div>
      <p v-for="warning in result?.warnings" :key="warning" class="wb-warn">
        {{ warning }}
      </p>
      <p v-if="plan?.status === 'already_applied'">
        {{ label('Repair already applied.', '此修复已执行。') }}
      </p>
      <p v-if="plan?.status === 'applied'">
        {{ label('Repair applied.', '修复已执行。') }}
      </p>
      <div v-if="plan?.verification" role="status">
        <p v-if="plan.verification.blocker_resolved">
          {{ label('Original blocker resolved', '原阻塞已解决') }}
        </p>
        {{
          label(
            plan.verification.remaining_blockers + ' remaining blockers',
            '剩余 ' + plan.verification.remaining_blockers + ' 项阻塞',
          )
        }}
      </div>
      <p v-if="plan?.status === 'rejected'">
        {{
          label('Repair rejected. Review a fresh preview.', '修复被拒绝，请重新预览。')
        }}
      </p>
      <p v-if="plan?.status === 'failed'">{{ label('Repair failed.', '修复失败。') }}</p>
      <p v-if="result?.availability === 'unavailable'">
        {{ label('Repair unavailable.', '修复暂不可用。') }}
      </p>
      <p v-if="error || result?.reason" role="status">{{ error || result?.reason }}</p>
      <div v-if="command" class="wb-row">
        <code>{{ command }}</code
        ><button class="wb-button" @click="copyCommand">
          {{ label('Copy command', '复制命令') }}</button
        >{{ feedback }}
      </div>
    </section>
    <template #footer
      ><button
        v-if="plan?.status === 'planned'"
        class="wb-button wb-primary"
        :disabled="!!busy || !plan.fingerprint"
        @click="run(true)"
      >
        {{ label('Apply', '确认执行') }}
      </button>
      <button
        v-if="newId"
        class="wb-button wb-primary"
        @click="emit('openWorkspace', newId)"
      >
        {{ label('Open New Workspace', '打开新工作区') }}
      </button>
      <button
        v-if="
          valid &&
          !busy &&
          !['planned', 'applied', 'already_applied'].includes(plan?.status ?? '')
        "
        class="wb-button"
        @click="run()"
      >
        {{ label('Re-preview', '重新预览') }}
      </button></template
    >
  </Dialog>
</template>
<style scoped>
table {
  width: 100%;
  border-collapse: collapse;
  text-align: start;
}
th,
td {
  text-align: start;
  padding: 0.4rem;
  overflow-wrap: anywhere;
  border-bottom: 1px solid var(--border-color);
}
small {
  display: block;
}
</style>
