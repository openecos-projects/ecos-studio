<script setup lang="ts">
import { computed, ref, watch, onScopeDispose } from 'vue'
import Dialog from 'primevue/dialog'
import type { ProjectDoctorFinding, ProjectDoctorResult } from '@ecos-studio/shared'
import { getOptionalDesktopApi } from '@/platform/desktop'
import { useWorkbenchI18n } from '../workbench-v2/workbenchV2I18n'

const props = defineProps<{ projectPath: string; disabled?: boolean }>()
const emit = defineEmits<{ repaired: [projectPath: string] }>()
const { label } = useWorkbenchI18n()
const report = ref<ProjectDoctorResult>()
const outcome = ref<ProjectDoctorResult>()
const error = ref('')
const open = ref(false),
  busy = ref(false)
let generation = 0
async function inspect(path: string, current: number) {
  const next = await getOptionalDesktopApi()?.diagnostics?.inspectProjectDoctor({
    projectPath: path,
  })
  if (generation === current) report.value = next
}
watch(
  () => props.projectPath,
  (path) => {
    const current = ++generation
    open.value = false
    outcome.value = report.value = undefined
    busy.value = false
    error.value = ''
    void inspect(path, current).catch(() => {})
  },
  { immediate: true, flush: 'sync' },
)
onScopeDispose(() => ++generation)
const findings = computed(() => report.value?.findings ?? [])
const actionFor = (check: ProjectDoctorFinding['check']) =>
  check === 'refresh-staging'
    ? 'reconcile'
    : check === 'invalid-workspace'
      ? undefined
      : 'fix'
function findingLabel(check: ProjectDoctorFinding['check']) {
  switch (check) {
    case 'missing-directory':
      return label('Remove the missing workspace registration', '移除缺失工作区的登记')
    case 'unregistered-directory':
      return label('Register this workspace directory', '登记此工作区目录')
    case 'refresh-staging':
      return label('Reconcile the interrupted refresh', '恢复中断的工作区刷新')
    case 'invalid-workspace':
      return label('Restore workspace files manually', '请手动恢复工作区文件')
  }
}
const actions = computed(() =>
  [...new Set(findings.value.map((f) => actionFor(f.check)))].filter(
    (a) => a !== undefined,
  ),
)
const command = (action: 'fix' | 'reconcile') =>
  action === 'fix' ? 'ecc project doctor --fix' : 'ecc project reconcile'
function showPreview() {
  open.value = true
  outcome.value = undefined
  error.value = ''
}

async function repair(action: 'fix' | 'reconcile') {
  if (!open.value || props.disabled || busy.value || !actions.value.includes(action))
    return
  const path = props.projectPath,
    current = generation
  busy.value = true
  error.value = ''
  outcome.value = undefined
  try {
    const result = await getOptionalDesktopApi()?.diagnostics.repairProjectDoctor({
      projectPath: path,
      action,
    })
    if (current !== generation) return
    outcome.value = result
    emit('repaired', path)
    await inspect(path, current)
  } catch (e) {
    if (current === generation) error.value = e instanceof Error ? e.message : String(e)
  } finally {
    if (current === generation) busy.value = false
  }
}
</script>
<template>
  <div
    v-if="
      report?.availability === 'checked' && report.status !== 'ok' && report.inconsistent
    "
    class="tech-card health"
    role="status"
  >
    <span>{{
      label(
        `${report.inconsistent} project structure issue${report.inconsistent === 1 ? '' : 's'} detected`,
        `检测到 ${report.inconsistent} 项项目结构问题`,
      )
    }}</span>
    <button class="wb-button wb-primary" @click="showPreview">
      {{ label('Inspect & Repair', '检查与修复') }}
    </button>
  </div>
  <Dialog
    v-if="open"
    v-model:visible="open"
    modal
    :closable="!busy"
    :close-button-props="{ 'aria-label': label('Close', '关闭') }"
    :close-on-escape="!busy"
    :header="label('Project structure', '项目结构')"
    :style="{ width: 'min(40rem,94vw)' }"
  >
    <ul class="doctor-findings">
      <li v-for="f in findings" :key="f.check + f.workspace">
        <strong>{{ f.check }}</strong> · <code>{{ f.workspace }}</code>
        <p>{{ f.detail }}</p>
        <span>{{ findingLabel(f.check) }}</span>
        <code v-if="actionFor(f.check)"> · {{ command(actionFor(f.check)!) }}</code>
      </li>
    </ul>
    <section v-if="outcome" role="status">
      <strong>{{ label('Repair result', '修复结果') }}</strong>
      <p>{{ outcome.reason || outcome.status }}</p>
      <p v-for="f in outcome.findings" :key="f.check + f.workspace">
        {{ f.workspace }} · {{ f.fix }} {{ f.fix_detail }}
      </p>
      <p
        v-for="(line, i) in [
          ...(outcome.reconcile?.repairs ?? []),
          ...(outcome.reconcile?.busy ?? []),
          ...(outcome.reconcile?.errors ?? []),
        ]"
        :key="i"
      >
        {{ line }}
      </p>
    </section>
    <p v-if="error" role="alert">{{ error }}</p>
    <template #footer
      ><button
        v-for="action in actions"
        :key="action"
        class="wb-button wb-primary"
        :disabled="busy || disabled"
        @click="repair(action)"
      >
        {{ label('Run', '运行') }} {{ command(action) }}
      </button></template
    >
  </Dialog>
</template>
<style scoped>
.health {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  gap: 8px;
}
.doctor-findings {
  padding-inline-start: 1.25rem;
  overflow-wrap: anywhere;
}
.doctor-findings li {
  margin-bottom: 0.75rem;
}
</style>
