<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import type {
  RtlStudioDraftFileInput,
  RtlStudioMpc66Check,
  RtlStudioSimulationDiagnostics,
} from '@ecos/ai-core'
import AiIcon from './AiIcon.vue'

const props = withDefaults(
  defineProps<{
    files: readonly RtlStudioDraftFileInput[]
    topModule?: string | null
    clockPort?: string | null
    noClock?: boolean
    mpc66Check?: RtlStudioMpc66Check | null
    fastcheckSummary?: {
      available: boolean
      passed: boolean
      diagnostics: readonly {
        severity: string
        message: string
        path?: string
        line?: number
      }[]
    } | null
    simulation?: RtlStudioSimulationDiagnostics | null
    simulationAvailable?: boolean
    busy?: boolean
    canRefine?: boolean
    primaryApplyLabel?: string
    secondaryApplyLabel?: string
  }>(),
  { simulationAvailable: undefined },
)
const emit = defineEmits<{
  updateFile: [payload: { path: string; content: string }]
  simulate: []
  refine: [instruction: string]
  applyPrimary: []
  applySecondary: []
}>()
const panelId = useId()
const selected = ref('')
const active = computed(
  () => props.files.find((file) => file.path === selected.value) ?? props.files[0],
)
const instruction = ref('')
const locked = computed(() => props.busy || !active.value)
const stale = ref(new Set<string>())
watch(
  () => props.fastcheckSummary,
  () => stale.value.delete('Fastcheck'),
)
watch(
  () => props.mpc66Check,
  () => stale.value.delete('MPC66'),
)
watch(
  () => props.simulation,
  () => stale.value.delete('仿真'),
)

function edit(event: Event) {
  if (!active.value || locked.value || !(event.target instanceof HTMLTextAreaElement))
    return
  stale.value = new Set(['Fastcheck', 'MPC66', '仿真'])
  emit('updateFile', { path: active.value.path, content: event.target.value })
}
function refine() {
  if (locked.value || !instruction.value.trim()) return
  emit('refine', instruction.value.trim())
  instruction.value = ''
}

function navigate(event: KeyboardEvent, index: number) {
  const count = props.files.length
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? count - 1
        : (index + (event.key === 'ArrowRight' ? 1 : -1) + count) % count
  selected.value = props.files[next].path
  if (event.currentTarget instanceof HTMLElement)
    event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
}

const checks = computed(() => {
  const fast = props.fastcheckSummary
  const mpc = props.mpc66Check
  const sim = props.simulation
  return [
    {
      name: 'Fastcheck',
      state: !fast
        ? 'pending'
        : !fast.available
          ? 'unavailable'
          : fast.passed
            ? 'pass'
            : 'fail',
    },
    ...(mpc
      ? [
          {
            name: 'MPC66',
            state: !mpc.checked ? 'pending' : mpc.passed ? 'pass' : 'fail',
          },
        ]
      : []),
    {
      name: '仿真',
      state:
        props.simulationAvailable === false
          ? 'unavailable'
          : sim
            ? sim.failureKind === 'none'
              ? 'pass'
              : 'fail'
            : props.simulationAvailable
              ? 'pending'
              : 'unavailable',
    },
  ].map(({ name, state }) => ({
    name,
    state: state !== 'unavailable' && stale.value.has(name) ? 'stale' : state,
  }))
})
const labels: Record<string, string> = {
  pending: '未运行',
  unavailable: '不可用',
  pass: '通过',
  fail: '未通过',
  stale: '需重新检查',
}
</script>
<template>
  <section class="ecos-ai card" aria-label="RTL 草稿预览" :aria-busy="busy">
    <header>
      <strong>{{ topModule || 'RTL 草稿' }}</strong>
      <small>{{
        noClock ? '无时钟' : clockPort ? '时钟 ' + clockPort : '时钟待确认'
      }}</small>
      <div class="checks" aria-live="polite">
        <span
          v-for="check in checks"
          :key="check.name"
          class="pill"
          :data-state="check.state"
        >
          {{ check.name }} {{ labels[check.state] }}
        </span>
      </div>
    </header>
    <div v-if="active">
      <div role="tablist" aria-label="草稿文件">
        <button
          v-for="(file, index) in files"
          :id="panelId + '-' + index"
          :key="file.path"
          type="button"
          role="tab"
          :aria-selected="file.path === active.path"
          :aria-controls="panelId"
          :tabindex="file.path === active.path ? 0 : -1"
          @click="selected = file.path"
          @keydown.left.right.home.end.prevent="navigate($event, index)"
        >
          <AiIcon name="file" />{{ file.path }}
          <small>{{ file.kind === 'rtl' ? 'RTL' : '测试台' }}</small>
        </button>
      </div>
      <div
        :id="panelId"
        role="tabpanel"
        :aria-labelledby="panelId + '-' + files.indexOf(active)"
      >
        <textarea
          :key="active.path"
          :value="active.content"
          :aria-label="'编辑 ' + active.path"
          spellcheck="false"
          autocapitalize="off"
          wrap="off"
          :readonly="busy"
          @input="edit"
        />
      </div>
    </div>
    <p v-else>暂无草稿文件。</p>
    <ul v-if="fastcheckSummary?.diagnostics.length && !stale.has('Fastcheck')">
      <li
        v-for="(item, i) in fastcheckSummary.diagnostics"
        :key="i"
        :data-state="item.severity === 'error' ? 'fail' : 'warn'"
      >
        <code v-if="item.path"
          >{{ item.path }}{{ item.line ? ':' + item.line : '' }}</code
        >
        {{ item.message }}
      </li>
    </ul>
    <ul v-if="mpc66Check?.issues.length && !stale.has('MPC66')">
      <li v-for="(issue, i) in mpc66Check.issues" :key="i">{{ issue.message }}</li>
    </ul>
    <template v-if="simulation && !stale.has('仿真')">
      <p>
        {{ simulationAvailable === false ? '上次仿真 · ' : '' }}{{ simulation.summary }}
      </p>
      <ul v-if="simulation.failedChecks.length">
        <li v-for="(line, i) in simulation.failedChecks" :key="i">
          <code>{{ line }}</code>
        </li>
      </ul>
      <div v-if="simulation.signals.length" class="wave">
        <table>
          <caption>
            波形摘要
            <span v-if="simulation.waveformSummary"
              >· {{ simulation.waveformSummary.totalTransitions }} 次变化 ·
              {{ simulation.waveformSummary.endTime }} ×
              {{ simulation.waveformSummary.timescale }}
              {{ simulation.waveformSummary.truncated ? '（已截断）' : '' }}</span
            >
          </caption>
          <thead>
            <tr>
              <th>信号</th>
              <th>位宽</th>
              <th>变化次数</th>
              <th>末值</th>
              <th>X/Z</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="signal in simulation.signals" :key="signal.name">
              <td>{{ signal.name }}</td>
              <td>{{ signal.width }}</td>
              <td>{{ signal.transitions }}</td>
              <td>{{ signal.lastValue }}</td>
              <td :data-state="signal.hasUnknown ? 'warn' : undefined">
                {{ signal.hasUnknown ? '有' : '无' }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
    <form v-if="canRefine" @submit.prevent="refine">
      <input
        v-model="instruction"
        aria-label="修改要求"
        placeholder="描述需要修改的逻辑或测试用例"
        :disabled="locked"
      />
      <button type="submit" :disabled="locked || !instruction.trim()">
        <AiIcon name="send" />继续修改
      </button>
    </form>
    <footer>
      <button
        type="button"
        :disabled="locked || !simulationAvailable"
        @click="emit('simulate')"
      >
        运行仿真
      </button>
      <button
        v-if="secondaryApplyLabel"
        type="button"
        :disabled="locked"
        @click="emit('applySecondary')"
      >
        {{ secondaryApplyLabel }}
      </button>
      <button
        class="primary"
        type="button"
        :disabled="locked"
        @click="emit('applyPrimary')"
      >
        {{ primaryApplyLabel || '应用草稿' }}
      </button>
    </footer>
  </section>
</template>
<style scoped src="./card.css"></style>
<style scoped src="./status.css"></style>
<style scoped>
.checks,
form,
[role='tablist'] {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  flex-wrap: wrap;
}
[role='tablist'] {
  margin-bottom: 0.45rem;
}
[aria-selected='true'] {
  color: var(--ecos-ai-accent);
  border-color: var(--ecos-ai-accent);
}
input,
textarea {
  border-radius: var(--ecos-ai-radius);
  border: 1px solid var(--ecos-ai-border);
  background: var(--ecos-ai-surface-alt);
  color: var(--ecos-ai-text);
  padding: 0.55rem;
  min-width: 0;
}
input {
  flex: 1 1 12rem;
}
textarea {
  display: block;
  resize: vertical;
  box-sizing: border-box;
  width: 100%;
  height: clamp(12rem, 34vh, 28rem);
  tab-size: 2;
}
textarea,
td {
  font: 0.82rem/1.6 var(--ecos-ai-font-mono);
}
.wave {
  overflow: auto;
  max-height: 16rem;
}
table {
  width: 100%;
  border-collapse: collapse;
  white-space: nowrap;
  text-align: left;
}
caption {
  text-align: start;
  font-weight: 600;
}
td,
th {
  padding: 0.35rem 0.6rem;
  border-bottom: 1px solid var(--ecos-ai-border);
}
footer button:first-child {
  margin-inline-end: auto;
}
</style>
