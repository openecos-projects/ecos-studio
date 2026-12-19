<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import type { AreaEstimateResult, AreaOptions, AreaRtlFile } from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'
import { useWorkspace } from '@/composables/useWorkspace'
import { getWorkspaceRuntimeSnapshotApi } from '@/api/workspaceResources'
import { updateWorkspaceConfigurationApi } from '@/api/workspace'
import AreaReport from './AreaReport.vue'

const route = useRoute()
const { currentProject, workspaceSession, invalidateWorkspaceResources } = useWorkspace()
const workspace = computed(() =>
  currentProject.value?.designTool === 'frontend'
    ? undefined
    : currentProject.value?.path,
)
const useProject = ref(!!workspace.value)
const rtl = ref(''),
  files = ref<AreaRtlFile[]>([]),
  top = ref(''),
  clock = ref(''),
  noClock = ref(false)
const target = ref<AreaOptions['targetProfile']>('mpc-frame')
const freq = ref<number | ''>(''),
  pins = ref<number | ''>(''),
  aspect = ref(1),
  util = ref(70)
const macro = ref(false),
  width = ref(600),
  height = ref(400),
  count = ref(1)
const estimate = shallowRef<AreaEstimateResult>()
const busy = ref(false),
  updating = ref(false),
  loading = ref(false),
  saving = ref(false),
  applied = ref(false)
const error = ref(''),
  revision = ref<number>()
const hasFloorplan = ref(false)
const saveError = ref('')
const locked = computed(() => busy.value || loading.value || saving.value)
let sequence = 0
let autoRun = route.query.run === '1'
function api() {
  const bridge = getDesktopApi().areaEstimate
  if (!bridge) throw Error('请更新 ECOS Studio 以启用面积预估。')
  return bridge
}
function message(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}
function reset() {
  sequence++
  estimate.value = undefined
  updating.value = false
  applied.value = false
  saveError.value = ''
  error.value = ''
  macro.value = false
}
async function cancel() {
  try {
    await api().cancel()
  } catch (e) {
    error.value = message(e)
  }
}
onUnmounted(() => {
  sequence++
  if (busy.value) void cancel()
})
watch(
  [workspace, () => workspaceSession.value.sessionId, useProject],
  async () => {
    if (busy.value) void cancel()
    busy.value = false
    reset()
    top.value = clock.value = freq.value = ''
    noClock.value = false
    revision.value = undefined
    hasFloorplan.value = false
    loading.value = false
    if (!workspace.value) useProject.value = false
    if (!useProject.value) return
    const token = sequence
    loading.value = true
    try {
      const session = workspaceSession.value
      const data = await getWorkspaceRuntimeSnapshotApi(session.workspaceId)
      if (token !== sequence) return
      if (data.directory !== workspace.value) throw Error('工作区已切换，请重试。')
      revision.value =
        data.engineeringSnapshot?.workspaceRevision ?? session.workspaceRevision
      hasFloorplan.value = data.flow.steps.some(
        (step) => step.name === 'pre_floorplan' || step.name === 'floorplan',
      )
      const p = data.parameters
      top.value = String(p['Top module'] ?? p.top_module ?? '')
      clock.value = String(p.Clock ?? p.clock ?? '')
      freq.value = Number(p['Frequency max [MHz]'] ?? p.frequency_max) || ''
    } catch (e) {
      if (token === sequence) error.value = message(e)
      return
    } finally {
      if (token === sequence) loading.value = false
    }
    if (autoRun) {
      autoRun = false
      void submit()
    }
  },
  { immediate: true },
)

function clearFiles() {
  files.value = []
  rtl.value = ''
  reset()
}
async function pickFiles() {
  const token = sequence
  loading.value = true
  try {
    const picked = await api().pickFiles()
    if (!picked.length || sequence !== token) return
    files.value = picked
    rtl.value = picked[0].content
    reset()
  } catch (e) {
    error.value = message(e)
  } finally {
    loading.value = false
  }
}
function options(): AreaOptions {
  return {
    targetProfile: target.value,
    aspectRatio: aspect.value,
    utilization: util.value / 100,
    targetFrequencyMhz: freq.value === '' ? undefined : freq.value,
    signalIoCount: pins.value === '' ? undefined : pins.value,
  }
}
async function submit() {
  if (locked.value) return
  reset()
  const token = sequence
  busy.value = true
  try {
    const source =
      useProject.value && workspace.value
        ? { workspacePath: workspace.value }
        : {
            files: [
              { path: files.value[0]?.path ?? 'design.sv', content: rtl.value },
              ...files.value.slice(1).map((f) => ({ ...f })),
            ],
          }
    const result = await api().run({
      ...source,
      ...options(),
      topModule: top.value || undefined,
      clockPort: noClock.value ? undefined : clock.value || undefined,
      noClock: noClock.value,
    })
    if (token !== sequence) return
    freq.value = result.measurement.clocks.assumedFrequencyMhz
    estimate.value = result
  } catch (e) {
    if (token === sequence) error.value = message(e)
  } finally {
    if (token === sequence) busy.value = false
  }
}
async function project() {
  const snapshotId = estimate.value?.snapshotId
  if (!snapshotId || locked.value) return
  const token = ++sequence
  updating.value = true
  applied.value = false
  saveError.value = ''
  error.value = ''
  try {
    const result = await api().whatIf({
      ...options(),
      snapshotId,
      hypotheticalMacros: macro.value
        ? [
            {
              name: 'RAM',
              widthUm: width.value,
              heightUm: height.value,
              count: count.value,
            },
          ]
        : [],
    })
    if (token === sequence) estimate.value = result
  } catch (e) {
    if (token === sequence) error.value = message(e)
  } finally {
    if (token === sequence) updating.value = false
  }
}
async function apply() {
  const result = estimate.value?.physicalEstimate
  const recommended = result?.scenarios?.recommended.recommendedCoreUtil
  if (
    !recommended ||
    !hasFloorplan.value ||
    !useProject.value ||
    revision.value == null ||
    result?.requiresResynthesisForVerification ||
    updating.value ||
    locked.value
  )
    return
  const token = sequence
  saving.value = true
  saveError.value = ''
  try {
    const saved = await updateWorkspaceConfigurationApi({
      commandId: crypto.randomUUID(),
      workspaceHandle: workspaceSession.value.workspaceId,
      expectedWorkspaceRevision: revision.value,
      configuration: {
        design: {},
        pdk: {},
        parameters: { 'floorplan.core_util': Number(recommended.toFixed(4)) },
      },
    })
    if (token !== sequence) return
    if (!('workspaceRevision' in saved) || typeof saved.workspaceRevision !== 'number')
      throw Error('未收到工作区更新版本，请刷新后重试。')
    workspaceSession.value.workspaceRevision = revision.value = saved.workspaceRevision
    invalidateWorkspaceResources('all')
    applied.value = true
  } catch (e) {
    if (token === sequence) saveError.value = message(e)
  } finally {
    saving.value = false
  }
}
</script>
<template>
  <div>
    <main class="planner stack">
      <header class="toolbar between">
        <div>
          <small>ICS55 9T / FAST ESTIMATE V1</small>
          <h1>流片面积预估</h1>
        </div>
        <div class="modes">
          <button
            type="button"
            :aria-pressed="useProject"
            :disabled="!workspace || locked"
            @click="useProject = true"
          >
            当前项目
          </button>
          <button
            type="button"
            :aria-pressed="!useProject"
            :disabled="locked"
            @click="useProject = false"
          >
            独立 RTL 快速试算
          </button>
        </div>
      </header>
      <form class="panel input-grid" @submit.prevent="submit">
        <div v-if="!useProject" class="stack">
          <div class="toolbar between">
            <b>RTL 源码 · 合计 ≤ 2 MiB</b
            ><button type="button" :disabled="locked" @click="pickFiles">
              选择 .v / .sv 文件
            </button>
          </div>
          <div v-if="files.length" class="toolbar">
            <span>{{ files.map((f) => f.path).join(' · ') }}（编辑首个文件）</span
            ><button type="button" :disabled="locked" @click="clearFiles">清空</button>
          </div>
          <textarea
            v-model="rtl"
            required
            :disabled="locked"
            spellcheck="false"
            placeholder="粘贴 Verilog 或 SystemVerilog 模块…"
            aria-label="RTL 编辑器"
            @input="reset"
          />
        </div>
        <div v-else class="stack">
          <small>PROJECT / RTL</small>
          <h2>{{ currentProject?.name }}</h2>
          <span>{{ workspace }}</span>
          <p>使用项目 RTL 和已绑定的宏库，按当前工作区参数综合。</p>
          <RouterLink to="/workspace/home">返回工作区</RouterLink>
        </div>
        <fieldset :disabled="locked">
          <label
            >目标模板<select v-model="target" @change="project">
              <option value="mpc-frame">MPC-Frame（≤ 1.0 mm²）</option>
              <option value="mpw">MPW（≥ 1.0 × 1.0 mm）</option>
              <option value="free">自由评估</option>
            </select></label
          >
          <label
            >用户 IO 数<input
              v-model.number="pins"
              type="number"
              min="0"
              placeholder="未映射"
              @input="project"
          /></label>
          <label
            >顶层模块<input v-model.trim="top" placeholder="自动识别" @input="reset"
          /></label>
          <label
            >时钟端口<input
              v-model.trim="clock"
              :disabled="noClock"
              placeholder="自动识别"
              @input="reset"
          /></label>
          <label
            >主频 MHz<input
              v-model.number="freq"
              type="number"
              min="0.001"
              step="any"
              placeholder="默认预算"
              @input="project"
          /></label>
          <label
            >宽高比 W/H<input
              v-model.number="aspect"
              type="number"
              required
              min=".25"
              max="4"
              step=".01"
              @input="project"
          /></label>
          <label
            ><input v-model="noClock" type="checkbox" @change="reset" /> 无时钟设计</label
          >
          <button class="primary" type="submit">
            {{
              busy
                ? '正在综合…'
                : estimate
                  ? '重新综合校验'
                  : useProject
                    ? '当前项目一键预估'
                    : '开始综合预估'
            }}
          </button>
        </fieldset>
      </form>
      <div v-if="busy" class="toolbar" role="status">
        <progress /> 本地 ECC 正在综合 <button @click="cancel">取消</button>
      </div>
      <p v-if="error" class="warning" role="alert">{{ error }}</p>
      <AreaReport v-if="estimate" :estimate="estimate" :stale="updating || !!error">
        <template #controls>
          <fieldset class="cards" :disabled="saving">
            <label
              >推荐场景目标利用率 {{ util }}%<input
                v-model.number="util"
                type="range"
                min="25"
                max="95"
                @input="project"
            /></label>
            <label
              >宽高比 {{ aspect
              }}<input
                v-model.number="aspect"
                type="range"
                min=".25"
                max="4"
                step=".05"
                @input="project"
            /></label>
            <label
              >目标频率 {{ freq }} MHz<input
                v-model.number="freq"
                type="range"
                min="1"
                :max="Math.max(1000, estimate.measurement.clocks.assumedFrequencyMhz)"
                @input="project"
            /></label>
          </fieldset>
          <div class="toolbar">
            <label
              ><input
                v-model="macro"
                :disabled="saving"
                type="checkbox"
                @change="project"
              />
              添加假设硬宏</label
            >
            <template v-if="macro">
              <label
                >宽 µm<input
                  v-model.number="width"
                  type="number"
                  min="1"
                  @input="project"
              /></label>
              <label
                >高 µm<input
                  v-model.number="height"
                  type="number"
                  min="1"
                  @input="project"
              /></label>
              <label
                >数量<input v-model.number="count" type="number" min="1" @input="project"
              /></label>
            </template>
            <span v-if="updating">更新投影中…</span>
          </div>
          <aside v-if="estimate.physicalEstimate.requiresResynthesisForVerification">
            固定综合快照投影 · 需重新综合确认
            <span v-if="macro">请在项目绑定真实硬宏后再验证。</span>
          </aside>
        </template>
        <template #apply>
          <div v-if="useProject" class="toolbar">
            <button
              class="primary"
              :disabled="
                locked ||
                applied ||
                !hasFloorplan ||
                revision == null ||
                estimate.physicalEstimate.requiresResynthesisForVerification
              "
              @click="apply"
            >
              {{ applied ? '已应用推荐 core_util' : '应用推荐 core_util 到当前项目' }}
            </button>
            <span v-if="saveError" class="warning" role="alert">{{ saveError }}</span>
            <span v-if="!hasFloorplan"
              >当前流程没有 Floorplan 步骤，无法应用 core_util。</span
            >
            <span v-else-if="revision == null">请重新打开工作区以获取版本信息。</span>
          </div>
        </template>
      </AreaReport>
    </main>
  </div>
</template>
<style scoped src="./area.css"></style>
