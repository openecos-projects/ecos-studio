<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { AiRtlIntakeReport } from '@ecos/ai-ui'
import {
  joinLocalPath,
  type LocalRtlImportMode,
  type LocalRtlInspectResult,
} from '@ecos-studio/shared'
import { aiWorkspaceApi } from '@/api/aiWorkspace'
import PpaPreflight from '../PpaPreflight.vue'
import DesktopAiDialog from '../DesktopAiDialog.vue'
import { useLocalProject } from '../useLocalProject'

const emit = defineEmits<{ close: [] }>()
const { busy, error, target, name, created, suggestName, perform, pickTarget, open } =
  useLocalProject(() => emit('close'))
const paths = shallowRef<string[]>([])
const mode = ref<LocalRtlImportMode>('reference')
const inspection = shallowRef<LocalRtlInspectResult>()
const top = ref('')
const clock = ref('')
const noClock = ref(false)
const frequency = ref(100)
const mpc = ref(false)
const ppaPreflight = ref(true)
const verifying = ref(false)
const report = computed(() => inspection.value?.report)
const suggestedParent = computed(() =>
  paths.value[0] ? joinLocalPath(paths.value[0], '..') : '',
)
const valid = computed(
  () =>
    name.value.trim() &&
    report.value?.structure.state === 'pass' &&
    (!mpc.value ||
      (report.value.mpc66Check?.passed && !noClock.value && clock.value === 'clock')) &&
    (noClock.value || (clock.value.trim() && frequency.value > 0)),
)

async function inspect(change: 'source' | 'top' | 'contract') {
  const request = {
    sourcePaths: paths.value,
    topModule: top.value || undefined,
    mpcContract: mpc.value ? ('mpc66_v1' as const) : ('generic' as const),
  }
  inspection.value = undefined
  const first = await aiWorkspaceApi.inspectLocalRtl({
    ...request,
    runVerification: false,
  })
  inspection.value = first
  const structure = first.report.structure
  if (change !== 'contract') {
    top.value = structure.recommendedTop ?? ''
    clock.value = structure.clockPort ?? ''
    noClock.value = structure.noClockRecommended
    mpc.value = structure.mpc66Detected
    if (change === 'source') suggestName(top.value)
  }
  if (!top.value || structure.state !== 'pass') return
  verifying.value = true
  try {
    inspection.value = await aiWorkspaceApi.inspectLocalRtl({
      sourcePaths: paths.value,
      topModule: top.value,
      mpcContract: mpc.value ? 'mpc66_v1' : 'generic',
      runVerification: true,
      ppaPreflight: ppaPreflight.value,
      targetFrequencyMhz: frequency.value || undefined,
    })
  } finally {
    verifying.value = false
  }
}
function pick(kind: 'files' | 'directory') {
  return perform(async () => {
    const result = await aiWorkspaceApi.pickLocalRtl({ kind })
    if (result.canceled || !result.paths.length) return
    paths.value = result.paths
    top.value = ''
    mpc.value = false
    await inspect('source')
  })
}
function create(autopilot = false) {
  return perform(async () => {
    if (created.value) return open(created.value, autopilot)
    if (!valid.value || (!target.value && !(await pickTarget(suggestedParent.value))))
      return
    const result = await aiWorkspaceApi.createProjectFromIntake({
      projectName: name.value.trim(),
      targetDirectory: target.value,
      importMode: autopilot ? 'copy' : mode.value,
      sourcePaths: paths.value,
      topModule: top.value,
      noClock: noClock.value,
      ...(!noClock.value
        ? { clockPort: clock.value.trim(), frequencyMhz: frequency.value }
        : {}),
      mpcContract: mpc.value ? 'mpc66_v1' : 'generic',
    })
    if (autopilot) mode.value = 'copy'
    await open(result, autopilot)
  })
}
</script>
<template>
  <DesktopAiDialog
    title="本地 RTL 自动流片"
    :busy="busy"
    :error="error"
    @close="emit('close')"
  >
    <fieldset :disabled="busy || !!created">
      <div class="ai-row">
        <button class="ai-btn" @click="pick('directory')">
          <i class="ri-folder-open-line" /> 选择本地目录
        </button>
        <button class="ai-btn" @click="pick('files')">
          <i class="ri-file-code-line" /> 选择 RTL 文件
        </button>
        <span class="ai-note">Verilog / SystemVerilog · 支持多选</span>
      </div>
      <details v-if="paths.length">
        <summary>{{ paths[0] }} · {{ inspection?.files.length ?? 0 }} 个文件</summary>
        <div v-for="file in inspection?.files" :key="file.path" class="ai-note">
          {{ file.relativePath }} {{ file.testbench ? '· 测试台，不参与综合' : '' }}
        </div>
      </details>
      <div class="ai-fields">
        <label class="mode"
          ><input type="radio" value="reference" v-model="mode" />原位引用本地目录<small
            class="ai-note"
            >直接关联现有代码目录，保持与本地 Git 同步</small
          ></label
        >
        <label class="mode"
          ><input type="radio" value="copy" v-model="mode" />复制到独立受管工程目录<small
            class="ai-note"
            >复制一份源码到新工程，避免误改原文件</small
          ></label
        >
      </div>
      <div class="ai-row">
        <label
          >工程名
          <input
            class="ai-input"
            aria-label="工程名"
            v-model.trim="name"
            maxlength="80"
            placeholder="根据顶层自动填写"
        /></label>
        <button
          class="ai-btn"
          @click="
            perform(async () => {
              await pickTarget(suggestedParent)
            })
          "
        >
          选择目标目录
        </button>
        <span class="ai-note">{{
          target ||
          (suggestedParent
            ? suggestedParent + '（创建时确认）'
            : '新工程将建在所选目录下')
        }}</span>
      </div>
      <div class="ai-fields">
        <label
          >顶层模块<select
            class="ai-input"
            v-model="top"
            @change="perform(() => inspect('top'))"
          >
            <option v-for="item in report?.structure.topCandidates" :key="item">
              {{ item }}
            </option>
          </select></label
        >
        <template v-if="!noClock">
          <label
            >时钟端口<input class="ai-input" v-model="clock" list="local-clocks"
          /></label>
          <datalist id="local-clocks">
            <option v-for="port in inspection?.clockCandidates" :key="port">
              {{ port }}
            </option>
          </datalist>
          <label
            >目标频率 (MHz)<input
              class="ai-input"
              type="number"
              min="0"
              v-model.number="frequency"
          /></label>
        </template>
      </div>
      <div class="ai-row">
        <label class="ai-choice"
          ><input type="checkbox" v-model="noClock" />无时钟（组合逻辑）</label
        >
        <label class="ai-choice"
          ><input
            type="checkbox"
            v-model="mpc"
            @change="perform(() => inspect('contract'))"
            :disabled="!top"
          />检查 MPC66 v1 五端口契约</label
        >
      </div>
    </fieldset>
    <AiRtlIntakeReport v-if="report" :report="report" :loading-verification="verifying" />
    <p v-else-if="busy" role="status">正在读取本地源码并识别结构…</p>
    <PpaPreflight
      v-model="ppaPreflight"
      :busy="busy"
      :result="inspection?.ppa"
      :goal="frequency"
    />
    <button
      v-if="ppaPreflight && inspection && top"
      type="button"
      class="ai-btn"
      :disabled="busy"
      @click="perform(() => inspect('contract'))"
    >
      重新体检
    </button>
    <details v-if="inspection?.fastcheck?.diagnostics?.length" class="ai-note">
      <summary>工具链诊断 · {{ inspection.fastcheck.diagnostics.length }} 条</summary>
      <div v-for="(item, index) in inspection.fastcheck.diagnostics" :key="index">
        {{ item.engine }} · {{ item.path }} {{ item.line }} · {{ item.message }}
      </div>
    </details>
    <div class="ai-row">
      <span class="ai-note"
        >Slang / Verilator ·
        {{
          report?.verification.state === 'unavailable'
            ? '工具未安装·未验证'
            : '校验耗时取决于本机环境'
        }}</span
      >
      <button
        class="ai-btn"
        :disabled="busy || (!valid && !created)"
        v-if="!created || mode === 'copy'"
        @click="create(true)"
      >
        启动 AI Autopilot 全自动流片<span v-if="mode === 'reference' && !created"
          >（复制源码到新工程）</span
        >
      </button>
      <button
        class="ai-btn primary"
        :disabled="busy || (!valid && !created)"
        @click="create()"
      >
        {{ created ? '重试打开工作区' : '创建工程并进入工作区' }}
      </button>
    </div>
  </DesktopAiDialog>
</template>
<style scoped>
fieldset {
  display: grid;
  gap: 16px;
  min-width: 0;
}
details {
  overflow-wrap: anywhere;
  max-height: 110px;
  overflow: auto;
}
summary {
  cursor: pointer;
}
.ai-fields .mode {
  grid-template-columns: auto 1fr;
  align-items: center;
  gap: 5px 9px;
  padding: 12px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  cursor: pointer;
}
.mode:has(:checked) {
  border-color: var(--accent-color);
  background: var(--accent-soft);
}
.mode small {
  grid-column: 2;
}
.primary {
  margin-inline-start: auto;
}
</style>
