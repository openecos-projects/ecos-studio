<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  buildTuningApprovalCopilotPrompt,
  buildTuningSessionReceipt,
  describePersistenceMode,
  isActiveTuningStatus,
  isProtectedTuningKey,
  isProtectedWorkspaceParameter,
  type AutopilotPersistenceMode,
  type TuningSessionRecord,
  type TuningCandidateProposal,
  type TuningSessionReceipt,
  type PpaRtlAttributionRecommendation,
} from '@ecos/ai-core'
import AiParetoFrontierCard from './AiParetoFrontierCard.vue'
import AiRtlAttributionCard from './AiRtlAttributionCard.vue'

const props = defineProps<{
  sessions: readonly TuningSessionRecord[]
  busy?: boolean
  persistenceMode?: AutopilotPersistenceMode
  showOpenLayout?: boolean
  showStudioAction?: boolean
}>()
const selectedSessionId = defineModel<string | null>('selectedSessionId')
const emit = defineEmits<{
  launch: []
  cancel: [sessionId: string]
  askAi: [prompt: string]
  approveRound: [sessionId: string, proposals: TuningCandidateProposal[]]
  previewAdopt: [workspaceId: string]
  harden: [workspaceId: string]
  openLayout: [workspaceId: string]
  exportReceipt: [receipt: TuningSessionReceipt]
  handoffStudio: [recommendation: PpaRtlAttributionRecommendation]
}>()
const session = computed(
  () => props.sessions.find((s) => s.id === selectedSessionId.value) ?? props.sessions[0],
)
const persistence = computed(
  () => props.persistenceMode && describePersistenceMode(props.persistenceMode),
)
const funnel = {
  synthesis_screen: 'L1 综合快筛',
  full_candidate: 'L2 完整候选',
  incremental_refine: '增量优化',
}
const states = {
  queued: '排队中',
  planning: '规划中',
  running_round: '运行中',
  awaiting_approval: '等待批准',
  succeeded: '已达标',
  stopped_budget: '预算耗尽',
  stopped_stagnation: '已停止改进',
  cancelled: '已取消',
  failed: '失败',
}
const candidateStates = {
  pending: '待运行',
  queued: '排队中',
  running: '运行中',
  succeeded: '已完成',
  failed: '失败',
  pruned: '已剪枝',
  cancelled: '已取消',
}
const pending = computed(() =>
  session.value?.status === 'awaiting_approval'
    ? session.value.rounds.at(-1)?.pendingProposals
    : null,
)
const drafts = ref<{ proposal: TuningCandidateProposal; lines: string }[]>([])
// Polling can replace an entire record without changing the pending decision.
watch(
  () => JSON.stringify([session.value?.id, session.value?.currentRound, pending.value]),
  () => {
    drafts.value = (pending.value ?? []).map((proposal) => ({
      proposal: { ...proposal },
      lines: proposal.sets.join('\n'),
    }))
  },
  { immediate: true },
)
const proposals = computed(() =>
  drafts.value.map(({ proposal, lines }) => ({
    ...proposal,
    label: proposal.label.trim(),
    sets: lines
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean),
  })),
)
function invalidEntry(entry: string) {
  const separator = entry.indexOf('=')
  const key = entry.slice(0, separator).trim()
  const value = entry.slice(separator + 1).trim()
  return (
    separator < 1 ||
    !key ||
    !value ||
    // The server validates the edited draft against the current project catalog.
    isProtectedTuningKey(key) ||
    isProtectedWorkspaceParameter(key, value)
  )
}
const invalid = computed(() =>
  proposals.value.some((p) => !p.label || !p.sets.length || p.sets.some(invalidEntry)),
)
function approve() {
  const current = session.value
  if (
    current?.status === 'awaiting_approval' &&
    !props.busy &&
    !invalid.value &&
    proposals.value.length
  )
    emit('approveRound', current.id, proposals.value)
}
const best = computed(() => {
  const current = session.value
  if (
    !current?.bestCandidateWorkspaceId ||
    current.paretoFrontier?.some(
      (s) => s.workspaceId === current.bestCandidateWorkspaceId,
    )
  )
    return undefined
  return current.rounds
    .flatMap((r) => r.proposedCandidates)
    .find((c) => !c.cleanedUp && c.workspaceId === current.bestCandidateWorkspaceId)
})
</script>
<template>
  <section class="ecos-ai card" aria-label="自动调参">
    <header>
      <h3>自动调参</h3>
      <button type="button" class="primary" :disabled="busy" @click="emit('launch')">
        启动调参
      </button>
    </header>
    <p v-if="!session" role="status">暂无调参会话</p>
    <template v-else>
      <label class="stack"
        >调参会话
        <select
          :value="session.id"
          :disabled="busy"
          @change="selectedSessionId = ($event.target as HTMLSelectElement).value"
        >
          <option v-for="s in sessions" :key="s.id" :value="s.id">
            {{ s.label || s.id }} · {{ states[s.status] }}
          </option>
        </select></label
      >
      <div class="row">
        <span class="pill" role="status">{{ states[session.status] }}</span>
        <span v-if="session.budget.mode" class="pill" data-state="active">{{
          session.budget.mode === 'deep_pareto' ? '深度 Pareto' : '快速达标'
        }}</span>
        <span v-if="persistence" class="pill" :title="persistence.detail">{{
          persistence.label
        }}</span>
        <span v-if="session.knobTiers" class="pill" :title="session.knobTiers.summary"
          >Tier-Core {{ session.knobTiers.coreKeys.length }} / Tier-PPA
          {{ session.knobTiers.ppaKeys.length }}</span
        >
      </div>
      <small v-if="persistence && !persistence.survivesWindowClose">{{
        persistence.detail
      }}</small>
      <p>
        轮次 {{ session.currentRound }} / {{ session.budget.maxRounds }} · 停滞
        {{ session.stagnationCount }} / {{ session.budget.stagnationLimit
        }}<template v-if="session.budget.maxWallSec">
          · 预算
          {{ Number((session.budget.maxWallSec / 3600).toFixed(2)) }} 小时</template
        >
      </p>
      <div v-if="session.inflationEstimate" class="inset">
        <strong
          :data-state="session.inflationEstimate.riskLevel === 'safe' ? 'pass' : 'warn'"
          >后端面积增长安全窗口</strong
        >{{ session.inflationEstimate.summary }}
      </div>
      <p v-if="session.errorMessage" role="alert">{{ session.errorMessage }}</p>
      <details
        v-for="round in session.rounds"
        :key="session.id + '-' + round.roundIndex"
        :open="round.roundIndex === session.currentRound"
      >
        <summary>第 {{ round.roundIndex }} 轮 · {{ round.plannerUsed }}</summary>
        <p>{{ round.analysisSummary }}</p>
        <small v-if="round.fallbackReason">{{ round.fallbackReason }}</small>
        <article v-for="c in round.proposedCandidates" :key="c.workspaceId" class="inset">
          <div class="row">
            <strong>{{ c.label }}</strong
            ><span class="pill">{{ candidateStates[c.status] }}</span
            ><span v-if="c.funnelStage" class="pill">{{ funnel[c.funnelStage] }}</span>
            <small v-if="c.cleanedUp">已自动清理</small>
          </div>
          <small>{{ c.workspaceId }} · {{ c.rationale }}</small>
          <code>{{ c.sets.join(' · ') }}</code>
          <p v-if="c.currentStep">
            {{ c.currentStep }} · {{ c.completedSteps ?? 0 }} / {{ c.totalSteps ?? '—' }}
          </p>
          <p v-if="c.goalCheck || c.score != null">
            {{ c.goalCheck?.summary }} · 得分 {{ c.score ?? '—' }}
          </p>
          <p v-if="c.failureSummary">{{ c.failureSummary }}</p>
          <div v-if="c.preRouteWarning" class="stack evidence">
            <strong data-state="warn"
              >布线前风险提示 · {{ c.preRouteWarning.stage }}</strong
            >
            <p>{{ c.preRouteWarning.summary }}</p>
          </div>
          <div v-if="c.pruneDetails" class="stack evidence">
            <strong data-state="warn"
              >{{
                c.pruneDetails.reason === 'pruned_pre_route_congestion'
                  ? '历史记录 · L2 布线前拥塞早停'
                  : '候选剪枝'
              }}
              · {{ c.pruneDetails.stage }}</strong
            >
            <div class="row">
              <span v-if="c.pruneDetails.stdCellUtilization != null"
                >stdUt {{ c.pruneDetails.stdCellUtilization }}</span
              >
              <span v-if="c.pruneDetails.congestionSeverity != null"
                >拥塞严重度 {{ c.pruneDetails.congestionSeverity }}</span
              >
              <span v-if="c.pruneDetails.setupWnsNs != null"
                >Setup WNS {{ c.pruneDetails.setupWnsNs }} ns</span
              >
            </div>
            <p>{{ c.pruneDetails.summary }}</p>
            <code
              v-if="!c.pruneDetails.summary.includes(c.pruneDetails.thresholdDetail)"
              >{{ c.pruneDetails.thresholdDetail }}</code
            >
          </div>
          <p v-else-if="c.pruneReason">{{ c.pruneReason }}</p>
        </article>
      </details>
      <form
        v-if="session.status === 'awaiting_approval'"
        class="stack"
        @submit.prevent="approve"
      >
        <h3>审核下轮参数</h3>
        <div v-for="(draft, i) in drafts" :key="i" class="inset">
          <label class="stack"
            >候选名称<input
              v-model="draft.proposal.label"
              required
              maxlength="80"
              :disabled="busy"
          /></label>
          <small>{{ draft.proposal.rationale }}</small>
          <label class="stack"
            >参数覆盖（每行 key=value）<textarea
              v-model="draft.lines"
              rows="3"
              required
              :disabled="busy"
            />
          </label>
        </div>
        <p v-if="invalid" role="alert">
          请填写候选名称，检查参数格式并移除受保护的设置。
        </p>
        <small v-if="!drafts.length">暂无待批准的候选方案</small>
        <footer>
          <button
            type="button"
            class="primary"
            :disabled="busy || invalid"
            @click="emit('askAi', buildTuningApprovalCopilotPrompt(session, proposals))"
          >
            问问 AI 怎么选
          </button>
          <button type="submit" :disabled="busy || invalid || !drafts.length">
            批准推进下一轮
          </button>
        </footer>
      </form>
      <AiParetoFrontierCard
        v-if="session.paretoFrontier?.length"
        mode="tuning"
        :solutions="session.paretoFrontier"
        :recommended-workspace-id="session.bestCandidateWorkspaceId"
        :busy="busy"
        :show-open-layout="showOpenLayout"
        @preview-adopt="emit('previewAdopt', $event.workspaceId)"
        @harden="emit('harden', $event)"
        @open-layout="emit('openLayout', $event)"
      />
      <AiRtlAttributionCard
        v-if="session.rtlRecommendations?.length"
        :recommendations="session.rtlRecommendations"
        :show-studio-action="showStudioAction"
        :busy="busy"
        @handoff-studio="emit('handoffStudio', $event)"
      />
      <div v-if="best" class="inset">
        <strong>最佳候选 · {{ best.label }}</strong>
        <footer>
          <button
            type="button"
            :disabled="busy"
            @click="emit('previewAdopt', best.workspaceId)"
          >
            预览并采纳
          </button>
          <button
            type="button"
            :disabled="busy"
            @click="emit('harden', best.workspaceId)"
          >
            一键补跑 Harden
          </button>
          <button
            v-if="showOpenLayout"
            type="button"
            :disabled="busy"
            @click="emit('openLayout', best.workspaceId)"
          >
            查看版图
          </button>
        </footer>
      </div>
      <footer>
        <button
          v-if="isActiveTuningStatus(session.status)"
          type="button"
          :disabled="busy"
          @click="emit('cancel', session.id)"
        >
          停止调参
        </button>
        <button
          type="button"
          :disabled="busy"
          @click="emit('exportReceipt', buildTuningSessionReceipt(session))"
        >
          导出调参收据
        </button>
      </footer>
    </template>
  </section>
</template>
<style scoped src="./card.css"></style>
<style scoped src="./status.css"></style>
<style scoped src="./monitor.css"></style>
<style scoped>
article {
  margin-top: 0.6rem;
}
.evidence {
  border-inline-start: 3px solid var(--ecos-ai-warn);
  padding-inline-start: 0.65rem;
}
textarea {
  resize: vertical;
}
</style>
