<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { scoutBadge } from '@/utils/evidenceBadges'
import { useRoute, useRouter } from 'vue-router'
import {
  AiAutopilotTimeline,
  AiAutopilotDecisionCard,
  AiParetoFrontierCard,
  AiRtlAttributionCard,
  AiDeliveryScorecard,
} from '@ecos/ai-ui'
import {
  autopilotStatusLabel,
  describePersistenceMode,
  isActiveAutopilotStatus,
} from '@ecos/ai-core/autopilot'
import type {
  AutopilotSessionSnapshot,
  AutopilotStartRequest,
  ProjectManifest,
  RunnerPersistenceInfo,
} from '@ecos-studio/shared'
import { aiRunnerApi } from '@/api/aiRunner'
import { useWorkspace } from '@/composables/useWorkspace'
import { useCopilotStore } from '@/stores/copilotStore'
import { discoverProjectForWorkspace } from '@/utils/projectManagementRead'
import { openDesktopEntry } from '../entry/desktopAiActions'
import { activeEntry, useRunnerWorkspace } from '../runnerWorkspace'
import { useRunnerSessions } from '../useRunnerSessions'
import AutopilotLaunch from './AutopilotLaunch.vue'

const { currentProject } = useWorkspace()
const router = useRouter()
const route = useRoute()
const copilot = useCopilotStore()
const openWorkspace = useRunnerWorkspace()
const manifest = shallowRef<ProjectManifest>()
const projectRoot = computed(() => manifest.value?.root_path)
const workspaceId = ref('')
const status = shallowRef<RunnerPersistenceInfo>()
const persistence = computed(
  () => status.value && describePersistenceMode(status.value.persistenceMode),
)
const requested = () =>
  route.query.launch === '1'
    ? ''
    : typeof route.query.session === 'string'
      ? route.query.session
      : undefined
const {
  sessions,
  requestedSession,
  selected: session,
  sessionRef,
  busy,
  error,
  loading,
  perform,
  cancel,
  openLayout,
  refresh,
} = useRunnerSessions(
  () => projectRoot.value,
  (s): s is AutopilotSessionSnapshot => 'goalMode' in s,
  (s) => isActiveAutopilotStatus(s.status),
  requested,
)
// Dashboard links use one session URL. Resolve ownership before opening the tuning panel.
watch(requestedSession, (record) => {
  if (record && 'sourceWorkspaceId' in record)
    void router.replace({
      path: '/workspace/home',
      query: {
        tuning: record.sessionId,
        projectRoot: record.projectRoot,
        workspaceId: record.sourceWorkspaceId,
      },
    })
})
const credential = ref<HTMLInputElement>()
const needsKey = computed(
  () =>
    session.value?.status === 'awaiting_credentials' ||
    session.value?.pendingDecision?.kind === 'credentials_needed',
)
const contextError = ref('')
watch(
  () => currentProject.value?.path,
  async (path, _, cleanup) => {
    let stale = false
    cleanup(() => {
      stale = true
    })
    manifest.value = undefined
    contextError.value = ''
    if (!path) {
      contextError.value = '请先打开后端工作区。'
      return
    }
    try {
      const m = await discoverProjectForWorkspace(path)
      if (stale) return
      const entry = m && activeEntry(m, path)
      if (!m || !entry || m.project_type === 'frontend')
        throw Error('请打开已注册到工程的后端工作区。')
      workspaceId.value = entry.workspace_id
      manifest.value = m
    } catch (e) {
      if (!stale) contextError.value = String(e)
    }
  },
  { immediate: true },
)
async function inspect() {
  try {
    status.value = await aiRunnerApi.getStatus()
  } catch (e) {
    error.value = String(e)
  }
}
onMounted(inspect)
function select(id: string) {
  return router.replace({
    path: '/workspace/autopilot',
    query: id ? { session: id } : { launch: '1' },
  })
}
async function launch(input: AutopilotStartRequest) {
  const result = await perform(() => aiRunnerApi.startAutopilot(input))
  if (result) await select(result.sessionId)
}
function retry() {
  if (
    session.value &&
    manifest.value?.workspaces.some(
      (w) => w.workspace_id === session.value?.workspaceId && w.status !== 'archived',
    )
  )
    workspaceId.value = session.value.workspaceId
  void select('')
}
async function decide(optionId: string, offline = false) {
  const input = sessionRef.value
  if (!input) return
  const result = await perform(() =>
    aiRunnerApi.submitDecision({
      ...input,
      optionId,
      ...(offline ? { credentialsAction: 'fallback_offline' as const } : {}),
    }),
  )
  if (result && optionId === 'switch_expert') {
    await copilot.setExperienceMode('expert')
    await router.push('/workspace/home')
  }
}
function choose(workspaceId: string) {
  const decision = session.value?.pendingDecision
  const option = decision?.options.find(
    (o) => o.kind === 'select_pareto' && (o.workspaceId ?? o.id) === workspaceId,
  )
  if (decision?.kind === 'pareto_choice' && option) decide(option.id)
  else error.value = '本次会话已结束方案选择，仍可查看版图。'
}
function resume() {
  const input = sessionRef.value
  const field = credential.value
  if (!input || !field) return
  const ephemeralKey = field.value.trim()
  field.value = ''
  if (ephemeralKey)
    void perform(
      () => aiRunnerApi.resumeWithCredentials({ ...input, ephemeralKey }),
      true,
    )
  else field.focus()
}
function signoff(id: string) {
  const root = projectRoot.value
  if (root) void perform(() => openWorkspace(root, id, { tab: 'signoff' }))
}
function reconnect() {
  error.value = ''
  inspect()
  refresh()
}
</script>
<template>
  <div class="autopilot wafer-grid-surface">
    <main>
      <header>
        <div class="title">
          <h1><i class="ri-rocket-line" /> AI Autopilot</h1>
          <strong>{{ manifest?.name }}</strong>
        </div>
        <div class="row">
          <span v-if="persistence" class="badge" :title="persistence.detail"
            ><i class="ri-server-line" /> {{ persistence.label }}</span
          >
          <button class="control" @click="router.push('/workspace/home')">
            <i class="ri-arrow-left-line" /> 返回 Workspace
          </button>
        </div>
      </header>
      <details v-if="status?.lingerEnabled === false">
        <summary>退出 Linux 登录后仍需运行？</summary>
        请启用用户服务并执行 <code>loginctl enable-linger $USER</code>。
      </details>
      <p v-if="contextError" role="alert">{{ contextError }}</p>
      <div v-if="error" role="alert">
        {{ error }}
        <button class="control" @click="reconnect">重试连接</button>
      </div>
      <template v-if="manifest && projectRoot">
        <div class="row">
          <label
            >Workspace
            <select
              class="control"
              :value="session?.workspaceId ?? workspaceId"
              :disabled="busy || !!session"
              @change="workspaceId = ($event.target as HTMLSelectElement).value"
            >
              <option
                v-if="
                  session &&
                  !manifest.workspaces.some(
                    (w) => w.workspace_id === session?.workspaceId,
                  )
                "
              >
                {{ session.workspaceId }}
              </option>
              <option
                v-for="w in manifest.workspaces.filter((w) => w.status !== 'archived')"
                :key="w.workspace_id"
                :value="w.workspace_id"
              >
                {{ w.workspace_id }}
              </option>
            </select>
          </label>
          <label
            >托管会话
            <select
              class="control"
              :value="session?.sessionId ?? ''"
              :disabled="busy"
              @change="select(($event.target as HTMLSelectElement).value)"
            >
              <option value="">新建托管</option>
              <option v-for="s in sessions" :key="s.sessionId" :value="s.sessionId">
                {{ s.workspaceId }} · {{ autopilotStatusLabel(s.status) }} ·
                {{ s.sessionId.slice(0, 8) }}
              </option>
            </select>
          </label>
          <button v-if="session" class="control" :disabled="busy" @click="select('')">
            ＋ 新建托管
          </button>
        </div>
        <p v-if="loading" role="status">正在连接托管服务…</p>
        <template v-else-if="session">
          <div v-if="session.scout" class="ai-row">
            <span class="wb-pill">{{
              scoutBadge(session.scout, session.config.noClock)
            }}</span>
            <span
              v-if="
                session.scout.status === 'failed' &&
                !session.config.noClock &&
                !Number.isFinite(session.scout.setupWnsNs)
              "
              >静态时序分析未完成</span
            >
          </div>
          <AiAutopilotTimeline
            :session="session"
            :persistence-mode="status?.persistenceMode ?? session.persistenceMode"
            :busy="busy"
            @cancel="cancel"
            @retry="retry"
          />
          <AiAutopilotDecisionCard
            :decision="session.pendingDecision"
            :status="session.status"
            :busy="busy"
            @choose="decide"
            @ask-ai="copilot.openWithPrompt($event)"
            @provide-credentials="credential?.focus()"
            @fallback-offline="decide('fallback_offline', true)"
          />
          <form
            v-if="needsKey"
            :key="session.sessionId"
            class="row"
            @submit.prevent="resume"
          >
            <label
              >临时密钥（仅限本次会话内存）<input
                ref="credential"
                class="control"
                type="password"
                autocomplete="off"
                maxlength="4096"
                required
                :disabled="busy"
            /></label>
            <button class="control" :disabled="busy">提交并继续</button>
            <button
              class="control"
              type="button"
              :disabled="busy"
              @click="decide('fallback_offline', true)"
            >
              改用纯离线确定性引擎继续
            </button>
          </form>
          <AiParetoFrontierCard
            v-if="session.paretoSolutions?.length"
            mode="autopilot"
            :solutions="session.paretoSolutions"
            :busy="busy"
            show-open-layout
            @select="choose($event.workspaceId)"
            @open-layout="openLayout"
          />
          <AiRtlAttributionCard
            v-if="session.rtlRecommendations?.length"
            :recommendations="session.rtlRecommendations"
            show-studio-action
            :busy="busy"
            @handoff-studio="
              openDesktopEntry('rtl_studio', projectRoot, $event.studioPromptHint)
            "
          />
          <AiDeliveryScorecard
            v-if="session.delivery"
            :delivery="session.delivery"
            :busy="busy"
            @open-layout="openLayout"
            @open-signoff="signoff"
            @export-signoff="signoff"
          />
        </template>
        <template v-else>
          <p v-if="requested() && !requestedSession" role="alert">
            当前工程中未找到该托管会话。
          </p>
          <AutopilotLaunch
            :project-root="projectRoot"
            :workspace-id="workspaceId"
            :busy="busy || !status"
            @start="launch"
          />
        </template>
      </template>
    </main>
  </div>
</template>
<style scoped>
.autopilot {
  overflow: auto;
  padding: clamp(14px, 3vw, 44px);
  font-size: 13px;
}
main {
  margin: auto;
  max-width: 1080px;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  overflow-wrap: anywhere;
}
header,
.row,
.title,
label {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
header {
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 6px;
}
h1 {
  font-size: 23px;
  letter-spacing: -0.6px;
  margin: 0;
}
h1 i {
  color: var(--accent-ink);
}
strong {
  border-left: 1px solid var(--border-color);
  padding-left: 12px;
}
label,
details,
strong {
  color: var(--text-secondary);
  min-width: 0;
}
summary,
button,
select {
  cursor: pointer;
}
.control,
.badge {
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 7px 10px;
  color: var(--text-primary);
  background: var(--bg-secondary);
  font: inherit;
  max-width: 100%;
}
.badge {
  border-radius: 18px;
  font-size: 12px;
  color: var(--accent-ink);
  background: color-mix(in srgb, var(--accent-color) 10%, var(--bg-secondary));
}
button:hover {
  border-color: var(--accent-color);
}
[role='alert'] {
  color: var(--error-color);
}
</style>
