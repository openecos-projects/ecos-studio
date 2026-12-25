<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { computed, ref, watch } from 'vue'
import { AiAutoTuningPanel } from '@ecos/ai-ui'
import {
  isActiveTuningStatus,
  type TuningSessionReceipt,
  type TuningCandidateProposal,
} from '@ecos/ai-core/tuning'
import {
  normalizeLocalPath,
  type TuningSessionSnapshot,
  type TuningStartRequest,
} from '@ecos-studio/shared'
import { aiRunnerApi } from '@/api/aiRunner'
import { useCopilotStore } from '@/stores/copilotStore'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { openDesktopEntry } from '../entry/desktopAiActions'
import { useRunnerSessions } from '../useRunnerSessions'
import DesktopAutoTuningLaunchModal from './DesktopAutoTuningLaunchModal.vue'

const props = defineProps<{
  projectRoot?: string
  workspaceId?: string
  requestedId?: string
  standalone?: boolean
}>()
const emit = defineEmits<{
  openWorkspace: [workspaceId: string]
  selectSession: [sessionId: string]
}>()
const expanded = ref(false)
const launching = ref(false)
const copilot = useCopilotStore()
const background = useBackgroundOperationStore()
const {
  sessions,
  selectedId,
  selected,
  sessionRef,
  busy,
  error,
  perform,
  cancel,
  openLayout,
  refresh,
} = useRunnerSessions(
  () => props.projectRoot,
  (s): s is TuningSessionSnapshot => 'sourceWorkspaceId' in s,
  (s) => isActiveTuningStatus(s.status),
  () => props.requestedId,
  true,
)
watch(
  () => selected.value?.sessionId,
  (id) => {
    if (id && id !== props.requestedId) emit('selectSession', id)
  },
)
const active = computed(() => sessions.value.find((s) => isActiveTuningStatus(s.status)))
watch(
  [() => active.value?.id, () => props.requestedId],
  ([id, requested]) => {
    if (id || requested) expanded.value = true
  },
  { immediate: true },
)
watch(
  () => {
    const normalizedRoot = props.projectRoot ? normalizeLocalPath(props.projectRoot) : ''
    if (!normalizedRoot) return undefined
    return background.runnerSessions?.find(
      (s) => normalizeLocalPath(s.projectRoot) === normalizedRoot && s.kind === 'tuning',
    )?.sessionId
  },
  (id) => {
    if (id && !sessions.value.some((s) => s.id === id)) void refresh()
  },
)
async function start(input: TuningStartRequest) {
  if (await perform(() => aiRunnerApi.startTuning(input))) launching.value = false
}
function approve(sessionId: string, proposals: TuningCandidateProposal[]) {
  const input = sessionRef.value
  if (input?.sessionId === sessionId)
    void perform(() => aiRunnerApi.approveTuningRound({ ...input, proposals }))
}
function harden(candidateWorkspaceId: string) {
  const input = sessionRef.value
  if (input)
    void perform(() =>
      aiRunnerApi.hardenTuningCandidate({ ...input, candidateWorkspaceId }),
    )
}
function preview(workspaceId: string) {
  if (
    window.confirm(
      ui('切换到候选工作区') +
        ' ' +
        workspaceId +
        ' ' +
        ui('预览结果？当前基线保持不变。'),
    )
  )
    emit('openWorkspace', workspaceId)
}
function download(receipt: TuningSessionReceipt) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(receipt, null, 2)], { type: 'application/json' }),
  )
  const link = document.createElement('a')
  link.download = receipt.sessionId + '-receipt.json'
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
function reconnect() {
  error.value = ''
  refresh()
}
function showLaunch() {
  launching.value = true
  error.value = ''
}
</script>
<template>
  <section v-if="projectRoot && workspaceId" class="tuning">
    <div v-if="!standalone" class="wb-row">
      <slot />
      <button class="wb-button" :aria-expanded="expanded" @click="expanded = !expanded">
        <i :class="expanded ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'" />
        {{ ui('AI 自动调参') }}
        <span v-if="active"
          >· {{ active.status === 'awaiting_approval' ? ui('等待批准') : ui('进行中') }}
          {{ ui('· 第') }} {{ active.currentRound }} {{ ui('轮') }}</span
        >
      </button>
    </div>
    <template v-if="standalone || expanded">
      <p v-if="error && !launching" role="alert">
        {{ error }}
        <button class="wb-button" @click="reconnect">{{ ui('刷新') }}</button>
      </p>
      <AiAutoTuningPanel
        v-model:selected-session-id="selectedId"
        :sessions="sessions"
        :busy="busy"
        :persistence-mode="selected?.persistenceMode"
        show-open-layout
        show-studio-action
        @launch="showLaunch"
        @ask-ai="copilot.openWithPrompt($event)"
        @cancel="cancel"
        @approve-round="approve"
        @harden="harden"
        @open-layout="openLayout"
        @preview-adopt="preview"
        @export-receipt="download"
        @handoff-studio="
          openDesktopEntry('rtl_studio', projectRoot, $event.studioPromptHint)
        "
      />
    </template>
    <DesktopAutoTuningLaunchModal
      v-if="launching"
      :project-root="projectRoot"
      :workspace-id="workspaceId"
      :busy="busy"
      :error="error"
      @start="start"
      @close="launching = false"
    />
  </section>
</template>
<style scoped>
.tuning {
  flex: none;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 6px;
  font-size: 12px;
  padding: 5px 0;
  max-width: 100%;
}
[role='alert'] {
  color: var(--error-color);
  overflow-wrap: anywhere;
}
</style>
