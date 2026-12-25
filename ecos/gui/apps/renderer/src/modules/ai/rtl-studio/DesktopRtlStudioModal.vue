<script setup lang="ts">
import { ui } from '@/i18n/messages'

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
  DesktopRtlStudioGenerateRequest,
  DesktopRtlStudioSimulateRequest,
  DesktopRtlTemplate,
  DesktopRtlContract,
  DesktopRtlFile,
} from '@ecos-studio/shared'
import CopilotConfigPopover from '@/components/copilot/CopilotConfigPopover.vue'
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
const settings = ref(false)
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

function choosePreset(item: (typeof RTL_STUDIO_PRESETS)[number]) {
  if (offline.value && !hasTemplate(item.id)) {
    settings.value = true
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
  draft.value = { ...d, files: d.files.map(replace), testbench: replace(d.testbench) }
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
      mode: instruction ? 'refine' : 'generate',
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
      ppaPreflight: ppaPreflight.value,
      targetFrequencyMhz: frequency.value || undefined,
    })
    draftContract.value = contract.value
    draft.value = result
    edited.value = false
    simulated.value = true
    clock.value = report.value?.structure.clockPort ?? ''
    noClock.value = report.value?.structure.noClockRecommended ?? false
    if (!instruction) suggestName(result.topModule)
  })
}
const diagnostics = computed(() => {
  const result = draft.value?.simulation
  if (!result?.simulatorAvailable || !simulated.value) return null
  return {
    ...(result.diagnostics ??
      classifySimulationOutput(
        {
          compiled: true,
          stdout: result.output,
        },
        { passed: result.passed },
      )),
    summary: result.summary,
    xzSignals: [],
    signals: [],
    tailEvents: [],
  }
})
function generateOfflineCheck() {
  return perform(async () => {
    const d = draft.value
    if (!d) return
    const checked = await aiWorkspaceApi.generateDraft({
      mode: 'refine',
      ppaPreflight: ppaPreflight.value,
      targetFrequencyMhz: frequency.value || undefined,
      source: 'offline-template',
      targetContract: draftContract.value,
      clockMode: 'auto',
      draft: contents(d),
    })
    draft.value = { ...checked, source: d.source }
    edited.value = false
    simulated.value = true
  })
}
function simulate() {
  return perform(async () => {
    const d = draft.value
    if (!d) return
    const simulation = await aiWorkspaceApi.simulateDraft(contents(d))
    draft.value = { ...d, simulation }
    simulated.value = true
  })
}
function apply(current = false, autopilot = false) {
  return perform(async () => {
    const d = draft.value
    if (!d) return
    if (created.value) return open(created.value, autopilot)
    if (
      report.value?.structure.state !== 'pass' ||
      report.value.mpc66Check?.passed === false
    )
      throw Error(ui('请先修复顶层模块或 MPC66 接口'))
    const all = [...d.files, d.testbench]
    if (current && props.projectRoot) {
      await aiWorkspaceApi.applyDraft({ projectRoot: props.projectRoot, files: all })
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
        {{ ui('已写入当前项目目录，请在项目管理源码页确认设计 RTL 配置（')
        }}{{ projectRoot }}）。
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
        <button class="ai-btn" :disabled="busy" @click="settings = !settings">
          {{ settings ? ui('返回草稿') : ui('模型设置') }}
        </button>
      </div>
      <template v-if="settings">
        <CopilotConfigPopover v-if="store.status" :status="store.status" />
        <p v-else role="alert">{{ store.error || '正在读取模型配置…' }}</p>
      </template>
      <template v-else>
        <p class="ai-note" v-if="!model">
          {{
            ui('未配置可用的模型端点。可直接使用离线模板，或在模型设置中连接本机模型。')
          }}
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
                : ui('本机未安装 iverilog / vvp · 未验证')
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
            {{ ui('目标项目：') }}{{ projectRoot }}
            {{ ui('· 仅新增文件，不覆盖已有文件') }}
          </p>
          <AiRtlDraftPreview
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
            :disabled="busy"
            @click="apply(false, true)"
          >
            {{ ui('交给 AI 托管全自动流片') }}
          </button>
        </template>
      </template>
    </template>
  </DesktopAiDialog>
</template>
