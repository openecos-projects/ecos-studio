<script setup lang="ts">
import { ui } from '@/i18n/messages'

import DraftVerification from './DraftVerification.vue'
import ProjectDraftChanges from './ProjectDraftChanges.vue'
import PpaPreflight from '../PpaPreflight.vue'
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { AiRtlDraftPreview } from '@ecos/ai-ui'
import { buildPhasedIntakeReport } from '@ecos/ai-core/intake'
import {
  RTL_STUDIO_PRESETS,
  RTL_STUDIO_OFFLINE_TEMPLATES,
  classifySimulationOutput,
  type RtlStudioPreset,
} from '@ecos/ai-core/rtl-studio'
import type {
  DesktopRtlStudioDraft,
  DesktopRtlStudioPreviewDraftResult,
  DesktopRtlStudioProjectContextResult,
  DesktopRtlStudioGenerateRequest,
  DesktopRtlStudioSimulateRequest,
  DesktopRtlTemplate,
  DesktopRtlContract,
  DesktopRtlFile,
} from '@ecos-studio/shared'
import { useCopilotStore } from '@/stores/copilotStore'
import { aiWorkspaceApi } from '@/api/aiWorkspace'
import DesktopAiDialog from '../DesktopAiDialog.vue'
import { useLocalProject } from '../useLocalProject'

const props = defineProps<{
  projectRoot?: string
  initialPrompt?: string
  example?: boolean
}>()
const emit = defineEmits<{ close: [] }>()
const store = useCopilotStore()
const { busy, error, target, name, created, suggestName, perform, pickTarget, open } =
  useLocalProject(() => emit('close'))
const model = computed(() => {
  const config = store.status?.config
  if (!config || config.sourceKind === 'offline' || config.mode !== 'byok') return ''
  return (config.roleBindings?.coding_repair || config.model || '').trim()
})
const source = ref<DesktopRtlStudioGenerateRequest['source']>('offline-template')
const offline = computed(() => source.value === 'offline-template')
const preset = shallowRef(RTL_STUDIO_PRESETS[0])
const prompt = ref(props.initialPrompt ?? '')
const contract = ref<DesktopRtlContract>('generic')
const clockMode = ref<DesktopRtlStudioGenerateRequest['clockMode']>('auto')
const draft = shallowRef<DesktopRtlStudioDraft>()
const draftContract = ref<DesktopRtlContract>('generic')
const clock = ref('')
const noClock = ref(false)
const ppaPreflight = ref(false)
const frequency = ref(100)
const edited = ref(false)
const simulated = ref(false)
const saved = ref(false)
const synced = ref(false)
const context = shallowRef<DesktopRtlStudioProjectContextResult>()
const targets = ref<string[]>([])
const preview = shallowRef<DesktopRtlStudioPreviewDraftResult>()
const confirmed = ref(false)
const sync = ref(true)
const overwriteCount = computed(
  () => preview.value?.filePreviews.filter((f) => f.status === 'overwrite').length ?? 0,
)
const ready = computed(
  () =>
    draft.value?.readyToApply !== false &&
    report.value?.structure.state === 'pass' &&
    report.value.mpc66Check?.passed !== false,
)
const blocked = computed(
  () =>
    !ready.value ||
    (!!props.projectRoot &&
      (!preview.value || (!!overwriteCount.value && !confirmed.value))),
)
// The shared preview has a single busy prop for the editor and all actions.
// Disable only its apply button while review is pending. apply() also enforces the gate.
function vApplyGate(el: HTMLElement, { value }: { value: boolean }) {
  const button = el.querySelector<HTMLButtonElement>('footer button.primary')
  if (button) button.disabled = value
}
function syncConfig(d: DesktopRtlStudioDraft) {
  return {
    syncEccToml: sync.value,
    topModule: d.topModule,
    testbenchPath: d.testbench.path,
    clockPort: noClock.value ? null : clock.value || null,
    noClock: noClock.value,
  }
}
async function refreshPreview(d: DesktopRtlStudioDraft) {
  confirmed.value = false
  preview.value = undefined
  if (!props.projectRoot) return
  if (d.filePreviews && (d.eccTomlPreview || !context.value?.hasEccToml)) {
    preview.value = { filePreviews: d.filePreviews, eccTomlPreview: d.eccTomlPreview }
    return
  }
  const refreshed = await aiWorkspaceApi.previewDraft?.({
    projectRoot: props.projectRoot,
    files: [...d.files, d.testbench],
    testbenchPath: d.testbench.path,
    syncProjectConfig: syncConfig(d),
  })
  if (draft.value?.files === d.files) preview.value = refreshed
}
function accept(d: DesktopRtlStudioDraft) {
  draft.value = d
  edited.value = false
  simulated.value = true
  clock.value = report.value?.structure.clockPort ?? ''
  noClock.value = report.value?.structure.noClockRecommended ?? false
  return refreshPreview(d)
}

function choosePreset(item: (typeof RTL_STUDIO_PRESETS)[number]) {
  if (offline.value && !hasTemplate(item.id)) {
    store.openSettings()
    return
  }
  select(item)
}
function hasTemplate(id: string): id is DesktopRtlTemplate {
  return id === 'pwm_generator_8bit' || Object.hasOwn(RTL_STUDIO_OFFLINE_TEMPLATES, id)
}
function select(item: RtlStudioPreset) {
  preset.value = item
  prompt.value = item.prompt
  contract.value = item.targetContract ?? 'generic'
  clockMode.value = item.clockMode
}
watch(model, (value) => {
  if (!value) source.value = 'offline-template'
})
watch(offline, (value) => {
  if (value) select(hasTemplate(preset.value.id) ? preset.value : RTL_STUDIO_PRESETS[0])
})
onMounted(async () => {
  if (props.projectRoot) {
    try {
      context.value = await aiWorkspaceApi.loadProjectRtlContext?.({
        projectRoot: props.projectRoot,
      })
      if (props.initialPrompt && context.value)
        targets.value = context.value.files
          .filter((f) => !f.testbench)
          .slice(0, 6)
          .map((f) => f.path)
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    }
  }
  if (props.example) {
    select(preset.value)
    await generate()
    if (!store.status) void store.refresh()
    return
  }
  if (!store.status) await store.refresh()
  if (!draft.value && !busy.value) {
    if (model.value) source.value = 'llm'
    else if (!props.initialPrompt) select(preset.value)
  }
})
const report = computed(() =>
  draft.value
    ? buildPhasedIntakeReport({
        files: draft.value.files,
        topModule: draft.value.topModule,
        mpcContract: draftContract.value,
      })
    : null,
)
const files = computed(() =>
  draft.value
    ? [
        ...draft.value.files.map((f) => ({ ...f, kind: 'rtl' as const })),
        { ...draft.value.testbench, kind: 'testbench' as const },
      ]
    : [],
)
function contents(d: DesktopRtlStudioDraft): DesktopRtlStudioSimulateRequest {
  const { topModule, testbenchTop, testbench, files } = d
  return { topModule, testbenchTop, testbench, files }
}
function edit(change: DesktopRtlFile) {
  const d = draft.value
  if (!d) return
  const replace = (f: DesktopRtlFile) => (f.path === change.path ? change : f)
  draft.value = {
    ...d,
    files: d.files.map(replace),
    testbench: replace(d.testbench),
    filePreviews: undefined,
    eccTomlPreview: undefined,
    verificationPassed: false,
  }
  if (props.projectRoot) {
    clock.value = report.value?.structure.clockPort ?? ''
    noClock.value = report.value?.structure.noClockRecommended ?? false
    const current = draft.value
    void refreshPreview(current).catch((e) => {
      if (draft.value?.files === current.files)
        error.value = e instanceof Error ? e.message : String(e)
    })
  }
  edited.value = true
  simulated.value = false
}
function generate(instruction?: string) {
  return perform(async () => {
    const current = draft.value
    const options: Pick<
      DesktopRtlStudioGenerateRequest,
      'mode' | 'clockMode' | 'targetContract' | 'draft'
    > = {
      clockMode: clockMode.value,
      targetContract: contract.value,
      mode:
        instruction || (!offline.value && targets.value.length) ? 'refine' : 'generate',
      ...(instruction && current ? { draft: contents(current) } : {}),
    }
    const id = preset.value.id
    let request: DesktopRtlStudioGenerateRequest
    if (offline.value) {
      if (!hasTemplate(id)) throw Error(ui('此预设需要模型'))
      request = { ...options, source: 'offline-template', template: id }
    } else {
      if (!model.value) throw Error(ui('请先配置模型'))
      request = { ...options, source: 'llm', prompt: instruction || prompt.value.trim() }
    }
    const result = await aiWorkspaceApi.generateDraft({
      ...request,
      ...(props.projectRoot && {
        projectRoot: props.projectRoot,
        targetFiles: offline.value ? [] : [...targets.value],
      }),
      ppaPreflight: ppaPreflight.value,
      targetFrequencyMhz: frequency.value || undefined,
    })
    draftContract.value = contract.value
    await accept(result)
    if (!instruction) suggestName(result.topModule)
  })
}
const diagnostics = computed(() => {
  const sim = draft.value?.simulation
  return simulated.value && sim?.simulatorAvailable ? (sim.diagnostics ?? null) : null
})
// Legacy runs can supply a text log without a structured waveform.
const legacyChecks = computed(() => {
  const sim = draft.value?.simulation
  if (!simulated.value || !sim?.simulatorAvailable || diagnostics.value) return []
  return classifySimulationOutput(
    { compiled: true, stdout: sim.output },
    { passed: sim.passed },
  ).failedChecks
})
function generateOfflineCheck() {
  return perform(async () => {
    const d = draft.value
    if (!d) return
    const checked = await aiWorkspaceApi.generateDraft({
      mode: 'refine',
      projectRoot: props.projectRoot,
      ppaPreflight: ppaPreflight.value,
      targetFrequencyMhz: frequency.value || undefined,
      source: 'offline-template',
      targetContract: draftContract.value,
      clockMode: 'auto',
      draft: contents(d),
    })
    await accept({ ...checked, source: d.source })
  })
}
function simulate() {
  return perform(async () => {
    const d = draft.value
    if (!d) return
    const simulation = await aiWorkspaceApi.simulateDraft(contents(d))
    draft.value = { ...d, simulation, verificationPassed: undefined }
    simulated.value = true
  })
}
function apply(current = false, autopilot = false) {
  return perform(async () => {
    const d = draft.value
    if (!d) return
    if (created.value) return open(created.value, autopilot)
    if (!ready.value) throw Error(ui('请先修复顶层模块或 MPC66 接口'))
    const all = [...d.files, d.testbench]
    if (current && props.projectRoot) {
      if (blocked.value || !preview.value) return
      const reviewed = preview.value
      const files = all.map((f) => {
        const entry = reviewed.filePreviews.find((p) => p.path === f.path)
        if (!entry) throw Error(ui('请重新预览文件变更'))
        return entry.baseSha256 ? { ...f, expectedBaseSha256: entry.baseSha256 } : f
      })
      const result = await aiWorkspaceApi.applyDraft({
        projectRoot: props.projectRoot,
        files,
        ...(reviewed.eccTomlPreview?.exists && {
          syncProjectConfig: {
            ...syncConfig(d),
            expectedEccTomlSha256: reviewed.eccTomlPreview.eccTomlSha256 ?? undefined,
            expectedManifestSha256: reviewed.eccTomlPreview.manifestSha256 ?? undefined,
            expectedFilelistSha256s: reviewed.eccTomlPreview.filelistSha256s,
          },
        }),
      })
      synced.value = !!result.eccTomlSynced
      saved.value = true
      return
    }
    if (
      !name.value.trim() ||
      (!noClock.value && (!clock.value.trim() || !(frequency.value > 0)))
    )
      throw Error(ui('请填写工程名、时钟端口和有效频率'))
    if (!target.value && !(await pickTarget())) return
    const result = await aiWorkspaceApi.applyDraft({
      projectRoot: target.value,
      files: all,
      newProject: {
        projectName: name.value.trim(),
        topModule: d.topModule,
        testbenchPath: d.testbench.path,
        mpcContract: draftContract.value,
        noClock: noClock.value,
        ...(!noClock.value
          ? { clockPort: clock.value.trim(), frequencyMhz: frequency.value }
          : {}),
      },
    })
    if (!result.project) throw Error(ui('未返回新建工程路径'))
    await open(result.project, autopilot)
  })
}
</script>
<template>
  <DesktopAiDialog
    :title="ui('RTL Studio · AI 一句话写芯片')"
    :busy="busy"
    :error="error"
    @close="emit('close')"
  >
    <template v-if="saved">
      <p role="status">
        {{
          synced
            ? ui('已安全写入当前项目并同步 ecc.toml')
            : ui('已写入当前项目目录，请在项目管理源码页确认设计 RTL 配置')
        }}
        · <code data-user-content>{{ projectRoot }}</code>
      </p>
      <button class="ai-btn primary" @click="emit('close')">{{ ui('完成') }}</button>
    </template>
    <template v-else-if="created">
      <button class="ai-btn" :disabled="busy" @click="apply()">
        {{ ui('重试打开工作区') }}
      </button>
      <button class="ai-btn" :disabled="busy" @click="apply(false, true)">
        {{ ui('交给 AI 托管全自动流片') }}
      </button>
    </template>
    <template v-else>
      <div class="ai-row">
        <label class="ai-choice"
          ><input
            type="radio"
            v-model="source"
            value="llm"
            :disabled="!model || busy"
          />{{ ui('当前配置的 AI 模型生成') }} {{ model }}</label
        >
        <label class="ai-choice"
          ><input
            type="radio"
            v-model="source"
            value="offline-template"
            :disabled="busy"
          />{{ ui('离线参考模板（无需模型）') }}</label
        >
        <button
          class="ai-btn"
          :disabled="busy"
          aria-haspopup="dialog"
          @click="store.openSettings()"
        >
          {{ ui('模型设置') }}
        </button>
      </div>
      <p class="ai-note" v-if="!model">
        {{ ui('未配置可用的模型端点。可直接使用离线模板，或在模型设置中连接本机模型。') }}
      </p>
      <div class="ai-row">
        <button
          v-for="item in RTL_STUDIO_PRESETS"
          :key="item.id"
          class="ai-btn"
          :disabled="busy"
          :aria-pressed="preset.id === item.id && (offline || prompt === item.prompt)"
          :title="ui(item.subtitle)"
          @click="choosePreset(item)"
        >
          {{ ui(item.title)
          }}{{ offline && !hasTemplate(item.id) ? ' ' + ui('· 打开模型设置') : '' }}
        </button>
      </div>
      <section v-if="context" class="project-context">
        <strong>{{ ui('当前项目 RTL') }}</strong> ·
        <code data-user-content>{{ context.topModule || '—' }}</code>
        <template v-if="!offline && context.files.length">
          <p class="ai-note">
            {{
              ui(
                '选择要修改的文件（最多 6 个）。所选源码会发送给当前模型，留空则生成独立模块。',
              )
            }}
          </p>
          <div class="ai-row targets">
            <label v-for="file in context.files" :key="file.path" class="ai-choice">
              <input
                type="checkbox"
                name="targetFiles"
                v-model="targets"
                :value="file.path"
                :disabled="busy || (targets.length >= 6 && !targets.includes(file.path))"
              />
              <code data-user-content>{{ file.path }}</code>
            </label>
          </div>
        </template>
      </section>
      <textarea
        v-if="!offline"
        v-model="prompt"
        class="ai-input"
        rows="3"
        maxlength="16384"
        :disabled="busy"
        :aria-label="ui('芯片需求')"
        :placeholder="ui('描述模块端口、时序行为和仿真检查点…')"
      />
      <template v-else>
        <p v-if="initialPrompt" class="ai-note">
          {{ ui('RTL 归因建议 ·') }} <span data-user-content>{{ initialPrompt }}</span
          >{{ ui('（配置模型后可使用此提示）') }}
        </p>
        <p class="ai-note">{{ ui(preset.prompt) }}</p>
      </template>
      <div class="ai-row">
        <label
          >{{ ui('时钟') }}
          <select class="ai-input" v-model="clockMode" :disabled="busy">
            <option value="auto">{{ ui('自动') }}</option>
            <option value="clocked">{{ ui('有时钟') }}</option>
            <option value="no_clock">{{ ui('无时钟') }}</option>
          </select></label
        >
        <label
          >{{ ui('接口') }}
          <select class="ai-input" v-model="contract" :disabled="busy">
            <option value="generic">{{ ui('通用') }}</option>
            <option value="mpc66_v1">MPC66 v1</option>
          </select></label
        >
        <button
          class="ai-btn primary"
          :disabled="busy || (!offline && !prompt.trim())"
          @click="generate()"
        >
          {{ offline ? ui('载入离线模板') : ui('生成 RTL 与测试台') }}
        </button>
        <span v-if="busy" role="status">{{ ui('处理中…') }}</span>
      </div>
      <PpaPreflight
        v-model="ppaPreflight"
        :busy="busy"
        :result="edited ? undefined : draft?.ppa"
        :goal="frequency"
      />
      <template v-if="draft">
        <div class="ai-row">
          <strong>{{
            draft.source === 'llm' ? ui('模型草稿') : ui('离线参考模板')
          }}</strong>
          <span class="ai-note">{{
            draft.simulation.simulatorAvailable
              ? ui('iverilog / vvp · 隔离仿真')
              : draft.simulation.summary || ui('本机未安装 iverilog / vvp · 未验证')
          }}</span>
          <button
            v-if="edited || ppaPreflight"
            class="ai-btn"
            :disabled="busy"
            @click="generateOfflineCheck"
          >
            {{ ui('重新体检') }}
          </button>
          <span v-if="!offline" class="ai-note">{{
            ui('继续优化代码会向当前模型发送草稿和修改要求。')
          }}</span>
        </div>
        <DraftVerification
          :draft="draft"
          :ready="ready"
          :edited="edited"
          :diagnostics="diagnostics"
        />
        <details v-if="report?.designability.findings.length" class="ai-note">
          <summary>
            {{ ui('词法体检发现') }} {{ report.designability.findings.length }}
            {{ ui('项风险') }}
          </summary>
          <div
            v-for="(finding, index) in report.designability.findings.slice(0, 6)"
            :key="index"
          >
            <span data-user-content>{{ finding.file }}:{{ finding.line }}</span> ·
            {{ finding.message }}
          </div>
        </details>
        <template v-if="!projectRoot">
          <strong>{{ ui('新工程配置') }}</strong>
          <div class="ai-fields">
            <label
              >{{ ui('新工程名')
              }}<input
                class="ai-input"
                v-model.trim="name"
                maxlength="80"
                :disabled="busy"
            /></label>
            <label class="ai-choice"
              ><span
                ><input type="checkbox" v-model="noClock" :disabled="busy" />
                {{ ui('无时钟') }}</span
              ></label
            >
            <template v-if="!noClock">
              <label
                >{{ ui('时钟端口')
                }}<input class="ai-input" v-model.trim="clock" :disabled="busy"
              /></label>
              <label
                >{{ ui('目标频率 (MHz)')
                }}<input
                  class="ai-input"
                  type="number"
                  min="0"
                  v-model.number="frequency"
                  :disabled="busy"
              /></label>
            </template>
          </div>
          <div class="ai-row">
            <button
              class="ai-btn"
              :disabled="busy"
              @click="
                perform(async () => {
                  await pickTarget()
                })
              "
            >
              {{ ui('选择目标目录') }}
            </button>
            <span class="ai-note"
              >{{ target || '打开时选择新工程的父目录' }}
              {{ ui('· 仅新增文件，不覆盖已有文件') }}</span
            >
          </div>
        </template>
        <p v-else class="ai-note">
          {{ ui('目标项目：') }} <code data-user-content>{{ projectRoot }}</code>
        </p>
        <ProjectDraftChanges
          v-if="projectRoot && preview"
          :preview="preview"
          :busy="busy"
          :overwrite-count="overwriteCount"
          v-model:confirmed="confirmed"
          v-model:sync="sync"
        />
        <code v-for="line in legacyChecks" :key="line" data-user-content>{{ line }}</code>
        <AiRtlDraftPreview
          v-apply-gate="busy || blocked"
          :files="files"
          :top-module="draft.topModule"
          :clock-port="clock"
          :no-clock="noClock"
          :mpc66-check="report?.mpc66Check"
          :fastcheck-summary="
            edited
              ? null
              : { ...draft.fastcheck, diagnostics: draft.fastcheck.diagnostics ?? [] }
          "
          :simulation="diagnostics"
          :simulation-available="draft.simulation.simulatorAvailable"
          :busy="busy"
          :can-refine="!offline && !!model"
          :primary-apply-label="
            projectRoot ? ui('应用到当前工程') : ui('打开工程并进入工作区')
          "
          @update-file="edit"
          @simulate="simulate"
          @refine="generate"
          @apply-primary="apply(Boolean(projectRoot))"
        />
        <button
          v-if="!projectRoot"
          class="ai-btn"
          :disabled="busy || blocked"
          @click="apply(false, true)"
        >
          {{ ui('交给 AI 托管全自动流片') }}
        </button>
      </template>
    </template>
  </DesktopAiDialog>
</template>

<style scoped>
.targets {
  max-height: 144px;
  overflow: auto;
  margin-top: 8px;
  overflow-wrap: anywhere;
}
.project-context {
  background: var(--bg-primary);
  padding: 10px;
  border-radius: 6px;
}
</style>
