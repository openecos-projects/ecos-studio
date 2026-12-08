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
      aria-label="调整 Copilot 宽度"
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
          aria-label="清空对话"
          title="清空对话"
          :disabled="
            !store.turns.length || store.busy || store.clearing || store.refreshing
          "
          @click="clearConversation"
        >
          <i class="ri-delete-bin-line" aria-hidden="true"></i>
        </button>
        <button
          type="button"
          class="icon-button"
          aria-label="导出诊断报告"
          title="导出诊断报告"
          :disabled="!store.turns.some((turn) => turn.context)"
          @click="exportReport"
        >
          <i class="ri-download-2-line" aria-hidden="true"></i>
        </button>
        <button
          type="button"
          class="icon-button"
          aria-label="Copilot 设置"
          title="Copilot 设置"
          :disabled="!store.status"
          :aria-expanded="showConfig"
          @click="showConfig = !showConfig"
        >
          <i class="ri-settings-3-line" aria-hidden="true"></i>
        </button>
        <button
          type="button"
          class="icon-button"
          aria-label="关闭 Copilot"
          title="关闭 Copilot"
          @click="store.open = false"
        >
          <i class="ri-close-line" aria-hidden="true"></i>
        </button>
      </div>
    </header>
    <div v-if="store.status" class="status">
      <span class="mode">{{ modeLabel }}</span>
      <span class="tag">{{ store.status.config.policy }}</span>
      <span
        v-if="!store.status.eccMcp.mcpSupported"
        class="tag"
        :title="store.status.eccMcp.detail ?? undefined"
        >ECC MCP 不可用</span
      >
    </div>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <CopilotConfigPopover v-if="showConfig && store.status" :status="store.status" />
    <div class="context" :title="context?.workspacePath ?? undefined">
      <i class="ri-folder-3-line" aria-hidden="true"></i>
      <span>{{ workspaceLabel }}</span>
      <span v-if="activeStep && context?.workspacePath" class="tag">{{
        activeStep
      }}</span>
    </div>

    <div ref="scrollArea" class="conversation" role="log" aria-label="Copilot 对话">
      <div v-if="!store.turns.length" class="quick-actions">
        <button
          v-for="item in shortcuts"
          :key="item.label"
          type="button"
          :disabled="!canSend"
          @click="send(item.prompt)"
        >
          <i :class="item.icon" aria-hidden="true"></i>{{ item.label }}
        </button>
      </div>
      <div v-for="(turn, index) in store.turns" :key="turn.runId ?? index" class="turn">
        <p class="user-message">{{ turn.prompt }}</p>
        <div
          v-if="turn.text"
          class="markdown"
          v-html="renderCopilotMarkdown(turn.text)"
        ></div>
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
        <p v-else-if="turn.state === 'aborted'" class="turn-status">已停止</p>
        <p v-else-if="turn.state === 'running' && !turn.text" class="turn-status">
          <i class="ri-loader-4-line" aria-hidden="true"></i> 正在处理…
        </p>
      </div>
    </div>

    <form class="composer" @submit.prevent="send(draft)">
      <p v-if="store.error" class="error" role="alert">{{ store.error }}</p>
      <textarea
        v-model="draft"
        rows="3"
        maxlength="16384"
        aria-label="向 Copilot 提问"
        placeholder="询问当前 Workspace…"
        :disabled="!context?.workspacePath"
        @keydown.enter.exact="submitOnEnter"
      />
      <div class="composer-actions">
        <button v-if="store.busy" type="button" class="send" @click="store.stop()">
          <i class="ri-stop-circle-line" aria-hidden="true"></i> 停止
        </button>
        <button v-else type="submit" class="send" :disabled="!canSend || !draft.trim()">
          <i class="ri-arrow-up-line" aria-hidden="true"></i> 发送
        </button>
      </div>
    </form>
  </aside>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import {
  COPILOT_MAX_WIDTH,
  COPILOT_MIN_WIDTH,
  useCopilotStore,
} from '@/stores/copilotStore'
import CopilotRtlDiffCard from './CopilotRtlDiffCard.vue'
import CopilotMacroPreviewCard from './CopilotMacroPreviewCard.vue'
import CopilotConfigPopover from './CopilotConfigPopover.vue'
import CopilotToolTrace from './CopilotToolTrace.vue'
import { copilotDiagnosticMarkdown } from './copilotDiagnosticMarkdown'
import { renderCopilotMarkdown } from './copilotMarkdown'

const props = defineProps<{ workspacePath?: string | null; activeStep?: string | null }>()
const store = useCopilotStore()
const showConfig = ref(false)
const { draft } = storeToRefs(store)
const notice = ref('')
const scrollArea = ref<HTMLElement | null>(null)
const context = computed(() => store.status?.activeContext)
const canSend = computed(
  () =>
    !store.busy &&
    !store.refreshing &&
    !store.clearing &&
    Boolean(context.value?.workspacePath),
)
const workspaceLabel = computed(() => {
  const path = context.value?.workspacePath
  if (path) return context.value?.workspaceId ?? path.split(/[\\/]/).filter(Boolean).pop()
  return store.refreshing ? '正在检查 Workspace…' : '未打开 Workspace'
})
const modeLabel = computed(() => {
  const config = store.status?.config
  if (config?.mode === 'byok')
    return config.byokProvider === 'anthropic' ? 'Anthropic API' : 'BYOK'
  return config?.localCliTool === 'codex' ? 'Codex' : 'Claude Code'
})

const shortcuts = [
  {
    label: '诊断当前 Workspace',
    icon: 'ri-stethoscope-line',
    prompt: '用 ECC MCP 诊断当前 Workspace，按影响排序总结发现和可执行的下一步。',
  },
  {
    label: '时序违例排查',
    icon: 'ri-timer-flash-line',
    prompt:
      '检查当前 Workspace 的时序违例。列出关键路径和最差 slack，并提供可定位的问题目标。',
  },
  {
    label: 'DRC & LVS 热点',
    icon: 'ri-focus-3-line',
    prompt:
      '检查当前 Workspace 的 DRC 与 LVS 报告，归纳问题热点并提供 Chip Viewer 定位目标。',
  },
  {
    label: '候选参数探索',
    icon: 'ri-git-branch-line',
    prompt: '基于当前 Workspace 的指标探索候选参数，给出候选变更和风险，并预览差异。',
  },
  {
    label: '版图视觉诊断',
    icon: 'ri-image-line',
    prompt:
      '用 Chip Viewer 截取当前步骤的版图视口，观察拥塞与宏单元布局，并给出具体修复建议。',
  },
  {
    label: '多候选 Sweep Pareto 寻优',
    icon: 'ri-line-chart-line',
    prompt:
      '为当前 Workspace 设计多组参数变体。权限允许时用 ecc_sweep_create 创建候选，再用 ecc_sweep_compare 比较 QoR 和 Pareto 前沿。只读模式下比较已有候选。若指标尚未生成，说明哪些候选需要运行。采纳前必须由用户确认。',
  },
]

async function clearConversation(): Promise<void> {
  notice.value = ''
  if (await store.clearHistory()) notice.value = '已清空当前 Workspace 的对话。'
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
  notice.value = '已下载 Markdown 诊断报告。'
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
    else {
      showConfig.value = false
      stopResize()
    }
  },
  { immediate: true },
)
watch(
  () => store.turns,
  async () => {
    const area = scrollArea.value
    if (!area || area.scrollHeight - area.clientHeight - area.scrollTop > 100) return
    await nextTick()
    area.scrollTop = area.scrollHeight
  },
  { deep: true },
)
onMounted(() => store.connect())
onUnmounted(() => {
  stopResize()
  store.disconnect()
})
</script>

<style scoped>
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
}
.resize {
  position: absolute;
  inset: 0 auto 0 -3px;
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
.status,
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
.status {
  padding: 0 16px 8px;
}
.mode {
  color: var(--text-secondary);
  font-size: 12px;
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
.notice {
  margin: 4px 14px;
  color: var(--text-secondary);
}
.conversation {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 14px;
}
.quick-actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 7px;
}
.quick-actions button {
  text-align: start;
  padding: 7px;
  border-radius: 6px;
  border: 1px solid var(--border-color);
  background: var(--bg-secondary);
}
.quick-actions i {
  margin-inline-end: 5px;
}
.turn {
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
