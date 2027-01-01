<template>
  <aside
    v-if="store.open"
    id="ai-copilot-drawer"
    class="copilot"
    :style="{ width: `${store.width}px` }"
    aria-label="EDA Copilot"
  >
    <div
      class="resize"
      role="separator"
      :aria-label="ui('调整 Copilot 宽度')"
      aria-orientation="vertical"
      :aria-valuemin="COPILOT_MIN_WIDTH"
      :aria-valuemax="COPILOT_MAX_WIDTH"
      :aria-valuenow="store.width"
      tabindex="0"
      @pointerdown="startResize"
      @keydown.left.prevent="store.setWidth(store.width + 16)"
      @keydown.right.prevent="store.setWidth(store.width - 16)"
    ></div>
    <header>
      <div class="heading">
        <i class="ri-sparkling-2-line" aria-hidden="true"></i>
        <h2>EDA Copilot</h2>
      </div>
      <div class="header-actions">
        <button
          type="button"
          class="icon-button"
          :aria-label="ui('清空对话')"
          :title="ui('清空对话')"
          :disabled="!store.turns.length || !canManageHistory"
          @click="clearConversation"
        >
          <i class="ri-delete-bin-line" aria-hidden="true"></i>
        </button>
        <button
          type="button"
          class="icon-button"
          :aria-label="ui('导出诊断报告')"
          :title="ui('导出诊断报告')"
          :disabled="!store.turns.some((turn) => turn.context)"
          @click="exportReport"
        >
          <i class="ri-download-2-line" aria-hidden="true"></i>
        </button>
        <button
          type="button"
          class="icon-button"
          :aria-label="ui('Copilot 设置')"
          :title="ui('Copilot 设置')"
          aria-haspopup="dialog"
          :aria-expanded="store.showConfig"
          @click="store.openSettings()"
        >
          <i class="ri-settings-3-line" aria-hidden="true"></i>
        </button>
        <button
          type="button"
          class="icon-button"
          :aria-label="ui('关闭 Copilot')"
          :title="ui('关闭 Copilot')"
          @click="store.open = false"
        >
          <i class="ri-close-line" aria-hidden="true"></i>
        </button>
      </div>
    </header>
    <CopilotModelBar
      v-if="store.status"
      :status="store.status"
      :expanded="store.showConfig"
      @configure="store.openSettings()"
    />
    <AgentSetup
      v-if="store.status"
      compact
      :status="store.status.eccMcp"
      :checking="store.refreshing"
      @resources="openResources"
    />
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <section
      v-if="showReadinessBanner"
      class="readiness-banner readiness-notice"
      role="status"
    >
      <div class="readiness-message">
        <i
          :class="modelFailed ? 'ri-error-warning-line' : 'ri-robot-2-line'"
          aria-hidden="true"
        ></i>
        <span>{{ readinessNotice }}</span>
      </div>
      <div class="readiness-actions">
        <button type="button" class="readiness-primary" @click="store.openSettings()">
          {{ ui('配置 AI 模型') }}
        </button>
        <button
          v-if="canRecheck"
          type="button"
          class="readiness-secondary"
          :disabled="readinessPending"
          @click="recheckReadiness"
        >
          {{ ui('重新检测') }}
        </button>
        <button
          v-if="canUseOffline"
          type="button"
          class="readiness-secondary"
          :disabled="readinessPending"
          @click="switchToOffline"
        >
          {{ ui('离线分析') }}
        </button>
      </div>
    </section>
    <div v-if="store.threads.length" class="threads">
      <select
        :aria-label="ui('当前对话')"
        :value="store.status?.selectedThreadId"
        :disabled="!canManageHistory"
        @change="store.selectThread(($event.target as HTMLSelectElement).value)"
      >
        <option
          data-user-content
          v-for="item in store.threads"
          :key="item.id"
          :value="item.id"
        >
          {{ item.id === 'default' ? ui(item.title) : item.title }}
        </option>
      </select>
      <button
        type="button"
        :disabled="!canManageHistory"
        @click="store.createThread(ui('对话') + ' ' + (store.threads.length + 1))"
      >
        {{ ui('＋ 新对话') }}
      </button>
      <button
        v-if="
          store.status?.selectedThreadId && store.status.selectedThreadId !== 'default'
        "
        type="button"
        :disabled="!canManageHistory"
        @click="removeThread"
      >
        {{ ui('删除') }}
      </button>
    </div>
    <div class="context" :title="context?.workspacePath ?? undefined">
      <i class="ri-folder-3-line" aria-hidden="true"></i>
      <span :data-user-content="context?.workspacePath ? true : undefined">{{
        workspaceLabel
      }}</span>
      <span v-if="activeStep && context?.workspacePath" class="tag">{{
        activeStep
      }}</span>
    </div>

    <div
      ref="scrollArea"
      class="conversation"
      role="region"
      aria-live="polite"
      :aria-label="ui('Copilot 对话')"
    >
      <AiProposalGuardBanner
        v-if="guardTone"
        :tone="guardTone"
        :mode="store.experienceMode"
      >
        {{
          ui('修改前会先展示预览卡片，确认后才会生效。探索性调参默认在安全副本中运行。')
        }}
      </AiProposalGuardBanner>
      <AiJobTrackerCard
        v-if="jobs.length"
        :jobs="jobs"
        @open-log="(id) => openLog(jobs.find((j) => j.jobId === id)?.currentStep)"
      />
      <AiQuickChips
        v-if="!store.turns.length"
        :chips="chips"
        :disabled="!canSend"
        @select="selectChip"
      />
      <div v-for="(turn, index) in store.turns" :key="turn.runId ?? index" class="turn">
        <p class="user-message" data-user-content>{{ turn.prompt }}</p>
        <div v-if="turn.text" class="markdown" v-html="turnMarkdown(turn)"></div>
        <CopilotTurnCards :turn="turn" />
        <CopilotRtlDiffCard v-for="p in turn.rtlProposals" :key="p.id" :proposal="p" />
        <CopilotMacroPreviewCard
          v-for="p in turn.macroProposals"
          :key="p.id"
          :proposal="p"
          :context="turn.context"
          :step="activeStep"
        />
        <CopilotToolTrace
          :traces="turn.traces"
          :captures="turn.captures"
          :actions="turn.actions"
          :candidates="turn.candidates"
          :sweep-comparisons="turn.sweepComparisons"
          :context="turn.context"
          :active-step="activeStep"
        />
        <p v-if="turn.error" class="error" role="alert">{{ turn.error }}</p>
        <p v-else-if="turn.state === 'aborted'" class="turn-status">{{ ui('已停止') }}</p>
        <p v-else-if="turn.state === 'running' && !turn.text" class="turn-status">
          <i class="ri-loader-4-line" aria-hidden="true"></i> {{ ui('正在处理…') }}
        </p>
      </div>
    </div>

    <form class="composer" @submit.prevent="send(draft)">
      <p v-if="store.error" class="error" role="alert">{{ store.error }}</p>
      <textarea
        v-model="draft"
        rows="3"
        maxlength="16384"
        :aria-label="ui('向 Copilot 提问')"
        :placeholder="ui('询问当前 Workspace…')"
        :disabled="!context?.workspacePath"
        @keydown.enter.exact="submitOnEnter"
      />
      <div class="composer-actions">
        <select
          v-if="store.status?.config.roleBindings?.coding_repair"
          v-model="store.role"
          :aria-label="ui('模型角色')"
        >
          <option value="chat">{{ ui('对话') }}</option>
          <option value="coding_repair">{{ ui('代码修复') }}</option>
        </select>
        <button v-if="store.busy" type="button" class="send" @click="store.stop()">
          <i class="ri-stop-circle-line" aria-hidden="true"></i> {{ ui('停止') }}
        </button>
        <button
          v-else
          type="submit"
          class="send"
          :disabled="!canSend || !draft.trim()"
          :title="sendButtonTitle"
        >
          <i class="ri-arrow-up-line" aria-hidden="true"></i> {{ ui('发送') }}
        </button>
      </div>
    </form>
  </aside>
</template>

<script setup lang="ts">
import { runtimeText, ui, uiList } from '@/i18n/messages'

import { useEcosupStore } from '@/stores/ecosupStore'
import { routerKey } from 'vue-router'
import { inject, computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import type { AiQuickChip } from '@ecos/ai-core'
import { buildQuickPromptChips } from '@ecos/ai-core/playbook'
import { AiQuickChips, AiProposalGuardBanner, AiJobTrackerCard } from '@ecos/ai-ui'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { getOptionalDesktopApi } from '@/platform/desktop'
import { workspaceHealth } from '../flow-insights/stepAiDiagnosis'
import AgentSetup from '../AgentSetup.vue'
import CopilotModelBar from './CopilotModelBar.vue'
import CopilotTurnCards from './CopilotTurnCards.vue'
import { workspaceJobs } from './copilotCards'
import { connectionError, useConnectionCheck } from './copilotConnection'
import { useCopilotActions } from './useCopilotActions'
import {
  COPILOT_MAX_WIDTH,
  COPILOT_MIN_WIDTH,
  useCopilotStore,
} from '@/stores/copilotStore'
import CopilotRtlDiffCard from './CopilotRtlDiffCard.vue'
import CopilotMacroPreviewCard from './CopilotMacroPreviewCard.vue'
import CopilotToolTrace from './CopilotToolTrace.vue'
import { copilotDiagnosticMarkdown } from './copilotDiagnosticMarkdown'
import { useI18n } from '@/i18n'
import { renderCopilotMarkdown } from './copilotMarkdown'

const props = defineProps<{ workspacePath?: string | null; activeStep?: string | null }>()
const router = inject(routerKey, null)
const store = useCopilotStore()
const { locale } = useI18n()
// A streaming turn has no runId until acknowledged. Weak keys also release old threads.
const rendered = new WeakMap<object, { text: string; html: string; locale: string }>()
function turnMarkdown(turn: { text: string }) {
  const cached = rendered.get(turn)
  if (cached?.text === turn.text && cached.locale === locale.value) return cached.html
  const html = renderCopilotMarkdown(turn.text)
  rendered.set(turn, { text: turn.text, html, locale: locale.value })
  return html
}
const check = useConnectionCheck()
const { draft } = storeToRefs(store)
const notice = ref('')
const scrollArea = ref<HTMLElement | null>(null)
const context = computed(() => store.status?.activeContext)
function openResources() {
  store.open = false
  void router?.push({ name: 'PluginTools' })
}
const connection = computed(() =>
  store.status ? check.display(store.status, store.role) : null,
)
const modelUnconfigured = computed(() => connection.value?.state === 'empty')
const modelFailed = computed(() => connection.value?.state === 'failed')
const isOfflineMode = computed(() => store.status?.config.sourceKind === 'offline')
const isTransientlyBusy = computed(
  () =>
    store.switchingMode ||
    store.clearing ||
    store.resolvingProposal ||
    store.busy ||
    store.refreshing,
)
const canManageHistory = computed(
  () => !isTransientlyBusy.value && Boolean(context.value?.workspacePath),
)
const canSend = computed(
  () =>
    canManageHistory.value &&
    store.agentReady &&
    !modelUnconfigured.value &&
    !modelFailed.value,
)
const showReadinessBanner = computed(
  () => !isTransientlyBusy.value && (!canSend.value || isOfflineMode.value),
)
const canRecheck = computed(() =>
  Boolean(store.status && !store.refreshing && (!store.agentReady || modelFailed.value)),
)
const canUseOffline = computed(() =>
  Boolean(
    store.status &&
    !isOfflineMode.value &&
    (modelUnconfigured.value || modelFailed.value),
  ),
)
const readinessNotice = computed(() => {
  if (!props.workspacePath && !context.value?.workspacePath)
    return ui('请先打开一个后端工作区。')
  if (!store.status || !context.value?.workspacePath)
    return ui('正在等待工作区的 Copilot 上下文就绪。')
  if (store.switchingMode) return ui('正在切换使用模式。')
  if (store.clearing || store.resolvingProposal) return ui('请等待当前操作完成。')
  if (store.busy) return ui('请等待当前回复完成。')
  if (store.refreshing) return ui('正在刷新 Copilot 状态。')
  const agent = store.status.eccMcp
  if (agent?.missingPrerequisites?.length) {
    const names = uiList(
      agent.missingPrerequisites.map((id) => (id === 'pdk:ics55' ? 'ICS55 9T PDK' : id)),
    )
    return ui('缺少本地组件（{0}），ECC Agent 暂不可用。', names)
  }
  if (agent && ['error', 'unsupported_cli'].includes(agent.availability)) {
    return agent.detail
      ? ui('ECC Agent 不可用：{0}', runtimeText(agent.detail))
      : ui('ECC Agent 不可用。')
  }
  if (modelUnconfigured.value) return ui('请先配置可用模型。')
  if (modelFailed.value)
    return connection.value?.error
      ? ui('当前模型不可用：{0}', runtimeText(connection.value.error))
      : ui('当前模型连接异常，请检查模型设置。')
  if (isOfflineMode.value) return ui('当前为离线分析模式，仅运行本地工作区诊断。')
  return ui('请等待 ECC Agent 就绪。')
})
const readinessPending = ref(false)
async function recheckReadiness() {
  readinessPending.value = true
  try {
    await store.refresh()
    if (modelFailed.value && store.status?.config.mode === 'byok')
      await check.verify(store.status.config, 'manual')
  } finally {
    readinessPending.value = false
  }
}
async function switchToOffline() {
  readinessPending.value = true
  try {
    await store.saveConfig({
      sourceKind: 'offline',
      mode: 'byok',
      egressPolicy: 'local_only',
    })
  } catch (cause) {
    store.error = runtimeText(connectionError(cause))
  } finally {
    readinessPending.value = false
  }
}
const sendButtonTitle = computed(() => {
  if (!canSend.value) return readinessNotice.value
  if (!draft.value.trim()) return ui('请先输入提问内容')
  return ui('发送')
})
const workspaceLabel = computed(() => {
  const path = context.value?.workspacePath
  if (path) return context.value?.workspaceId ?? path.split(/[\\/]/).filter(Boolean).pop()
  return store.refreshing ? ui('正在检查 Workspace…') : ui('未打开 Workspace')
})
const session = useBackendWorkspaceSession()
const background = useBackgroundOperationStore()
const jobs = computed(() =>
  workspaceJobs(background.operations, context.value?.workspacePath),
)
const { openLog } = useCopilotActions(() => props.workspacePath)
const guardTone = computed(() => {
  const config = store.status?.config
  if (config?.sourceKind === 'offline') return 'offline'
  if (
    config?.sourceKind === 'local-discovered' ||
    config?.mode === 'local-cli' ||
    config?.egressPolicy === 'local_only'
  )
    return 'local'
  return store.experienceMode === 'beginner' ? 'info' : null
})
const chips = computed(() =>
  buildQuickPromptChips({
    experienceMode: store.experienceMode,
    stepId: props.activeStep,
    status: workspaceHealth(
      session.workspacePath === props.workspacePath ? session.projection.data : null,
    ),
  }),
)
function selectChip(chip: AiQuickChip) {
  if (chip.autoSend && store.experienceMode === 'beginner') send(chip.prompt)
  else draft.value = chip.prompt
}

function removeThread() {
  const id = store.status?.selectedThreadId
  if (id && window.confirm(ui('删除该对话及其历史记录？'))) void store.deleteThread(id)
}
async function clearConversation(): Promise<void> {
  notice.value = ''
  if (await store.clearHistory()) notice.value = ui('已清空当前 Workspace 的对话。')
}

function exportReport(): void {
  const report = copilotDiagnosticMarkdown(store.turns)
  const url = URL.createObjectURL(
    new Blob([report], { type: 'text/markdown;charset=utf-8' }),
  )
  const link = document.createElement('a')
  link.href = url
  link.download = 'copilot-diagnostic.md'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  notice.value = ui('已下载 Markdown 诊断报告。')
}

function send(prompt: string): void {
  if (!canSend.value || !prompt.trim()) return
  draft.value = ''
  void store.sendMessage(prompt.trim(), props.activeStep)
}

function submitOnEnter(event: KeyboardEvent): void {
  if (event.isComposing) return
  event.preventDefault()
  send(draft.value)
}

let resizing: AbortController | null = null
function stopResize(): void {
  resizing?.abort()
  resizing = null
}

function startResize(event: PointerEvent): void {
  if (event.button !== 0) return
  event.preventDefault()
  stopResize()
  const startX = event.clientX
  const startWidth = store.width
  const controller = new AbortController()
  resizing = controller
  const options = { signal: controller.signal }
  window.addEventListener(
    'pointermove',
    (move) => {
      if (move.pointerId === event.pointerId)
        store.setWidth(startWidth + startX - move.clientX)
    },
    options,
  )
  window.addEventListener('pointerup', stopResize, options)
  window.addEventListener('pointercancel', stopResize, options)
  window.addEventListener('blur', stopResize, options)
}

watch(
  () => props.workspacePath,
  (path) => {
    notice.value = ''
    store.setWorkspace(path ?? null)
  },
  { immediate: true },
)
watch(
  () => store.open,
  (open) => {
    if (open) void store.refresh()
    else stopResize()
  },
  { immediate: true },
)
watch([() => store.turns.length, () => store.turns.at(-1)?.text.length], async () => {
  const area = scrollArea.value
  if (!area || area.scrollHeight - area.clientHeight - area.scrollTop > 100) return
  await nextTick()
  area.scrollTop = area.scrollHeight
})
watch(
  () => store.launchedTuningId,
  async (id) => {
    if (!id) return
    if (router) await router.push({ path: '/workspace/ai-tools', query: { tuning: id } })
  },
)
const ecosup = useEcosupStore()
watch(
  () => ecosup.completion,
  () => {
    if (store.open) void store.refresh()
  },
)
let unsubscribeResources: (() => void) | undefined

onMounted(() => {
  store.connect()
  const api = getOptionalDesktopApi()
  unsubscribeResources = api?.resources?.onChanged?.(() => {
    if (store.open) void store.refresh()
  })
})
onUnmounted(() => {
  unsubscribeResources?.()
  unsubscribeResources = undefined
  stopResize()
  store.disconnect()
})
</script>

<style scoped>
.agent-setup {
  margin-inline: 14px;
}
.threads {
  display: flex;
  gap: 8px;
  padding: 6px 14px;
}
.threads select {
  flex: 1;
  min-width: 0;
}
.threads button,
select {
  background: var(--bg-secondary);
  color: inherit;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 4px 8px;
  font: inherit;
}
.copilot {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 0 0 auto;
  min-height: 0;
  max-width: calc(100% - 16px);
  border-left: 1px solid var(--border-color);
  color: var(--text-primary);
  background: var(--bg-primary);
  font-size: 13px;
  padding-bottom: var(--terminal-panel-height, 0px);
  overflow: hidden;
}
.resize {
  position: absolute;
  inset: 0 auto 0 0;
  z-index: 2;
  width: 6px;
  cursor: col-resize;
  touch-action: none;
}
.resize:hover,
.resize:focus-visible {
  background: var(--accent-color, #688ee8);
  opacity: 0.6;
}
header,
.heading,
.header-actions,
.context {
  display: flex;
  align-items: center;
  gap: 7px;
}
header {
  justify-content: space-between;
  padding: 10px 14px 4px;
}
.heading i {
  color: var(--accent-color, #688ee8);
  font-size: 17px;
}
h2 {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
}
button {
  font: inherit;
  color: inherit;
  cursor: pointer;
}
button:disabled {
  opacity: 0.45;
  cursor: default;
}
.icon-button {
  background: transparent;
  border: 0;
  border-radius: 4px;
  padding: 4px;
  font-size: 16px;
}
.icon-button:hover:enabled {
  background: var(--bg-secondary);
}
.tag {
  font-size: 11px;
  border: 1px solid var(--border-color);
  padding: 1px 6px;
  border-radius: 999px;
  white-space: nowrap;
}
.context {
  min-width: 0;
  margin: 4px 14px 0;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--bg-secondary);
  color: var(--text-secondary);
}
.context span:first-of-type {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.readiness-banner {
  margin: 6px 14px;
  padding: 8px 10px;
  border-left: 2px solid var(--accent-color);
  border-radius: 6px;
  background: var(--bg-secondary);
  font-size: 12px;
}
.readiness-message {
  display: flex;
  gap: 6px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.readiness-message i {
  color: var(--accent-ink, var(--accent-color));
}
.readiness-message .ri-error-warning-line {
  color: var(--warning-color);
}
.readiness-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}
.readiness-actions button {
  border-radius: 5px;
  padding: 3px 7px;
  font-size: 11px;
}
.readiness-primary {
  border: 1px solid transparent;
  background: var(--accent-action, var(--accent-color));
  color: var(--accent-text);
}
.readiness-primary:hover {
  background: var(--accent-action-hover);
}
.readiness-secondary {
  border: 1px solid var(--border-color);
  background: transparent;
  color: var(--text-secondary);
}
.readiness-secondary:hover:enabled {
  background: var(--hover-bg);
  color: var(--text-primary);
}
.notice {
  margin: 4px 14px;
  color: var(--text-secondary);
}
.conversation {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px;
}
.conversation > .ecos-ai {
  margin-bottom: 12px;
}
.turn {
  grid-template-columns: minmax(0, 1fr);
  display: grid;
  gap: 8px;
  margin-bottom: 14px;
}
.user-message {
  justify-self: end;
  max-width: 92%;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  padding: 7px 10px;
  margin: 0;
  border-radius: 8px;
  background: var(--bg-secondary);
}
.markdown {
  line-height: 1.55;
  overflow-wrap: anywhere;
}
.markdown :deep(p) {
  margin: 0 0 6px;
}
.markdown :deep(pre) {
  white-space: pre-wrap;
  padding: 7px;
  background: var(--bg-secondary);
  border-radius: 6px;
}
.markdown :deep(table) {
  display: block;
  max-width: 100%;
  overflow: auto;
}
.markdown :deep(a) {
  color: var(--accent-color, #688ee8);
}
.turn-status,
.error {
  margin: 0;
  overflow-wrap: anywhere;
}
.turn-status {
  color: var(--text-secondary);
}
.error {
  color: var(--error-color, #da6565);
}
.composer {
  padding: 10px 14px;
  border-top: 1px solid var(--border-color);
  display: grid;
  gap: 6px;
}
textarea {
  resize: vertical;
  width: 100%;
  max-height: 160px;
  padding: 8px;
  background: var(--bg-secondary);
  color: inherit;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  font: inherit;
}
.composer-actions {
  display: flex;
  justify-content: flex-end;
}
.send {
  padding: 5px 10px;
  border-radius: 6px;
  border: 1px solid var(--border-color);
  background: var(--bg-secondary);
}
</style>
