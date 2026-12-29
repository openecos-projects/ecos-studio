<script setup lang="ts">
import {
  buildIcs55_9tClosureRecipes,
  buildIcs55_9tSweepRequest,
  isExcludedClosureCandidate,
  pickBestClosureCandidate,
  type AutoClosurePreset9T,
  type AutoClosureSweepPayload,
  type ClosureCandidateInput,
  type ClosureRecipe9TId,
  type ClosureRecipeCurrentParams,
  type ClosureRecipeMetrics,
  type AiToolPolicy,
} from '@ecos/ai-core'
import AiIcon from './AiIcon.vue'
import { computed, ref, watch } from 'vue'

const MIN_SWEEP_RECIPES = 2
const MAX_SWEEP_RECIPES = 3

const props = withDefaults(
  defineProps<{
    currentParams?: ClosureRecipeCurrentParams | null
    currentMetrics?: ClosureRecipeMetrics | null
    candidates?: readonly ClosureCandidateInput[]
    baselineWorkspaceId?: string | null
    activeWorkspaceId?: string | null
    fromStep?: string
    sweepPrefix?: string
    busy?: boolean
    disabled?: boolean
    settingBaselineId?: string | null
    toolPolicy?: AiToolPolicy
    showLayoutAction?: boolean
    workspaceQuota?: { used: number; limit: number } | null
    error?: string | null
  }>(),
  {
    currentParams: null,
    currentMetrics: null,
    candidates: () => [],
    baselineWorkspaceId: null,
    activeWorkspaceId: null,
    fromStep: 'Floorplan',
    sweepPrefix: 'closure_9t',
    busy: false,
    disabled: false,
    settingBaselineId: null,
    workspaceQuota: null,
    error: null,
  },
)

const emit = defineEmits<{
  launchSweep: [payload: AutoClosureSweepPayload, recipes: AutoClosurePreset9T[]]
  setBaseline: [workspaceId: string]
  openWorkspace: [workspaceId: string]
  openSignoff: [workspaceId: string]
  openLayout: [workspaceId: string]
}>()

const readOnly = computed(() => props.disabled || props.toolPolicy === 'read-only')
// An empty workspace is distinct from the complete registry used for ID checks.
const recipes = computed(() => {
  const available = buildIcs55_9tClosureRecipes(
    props.currentParams ?? {},
    props.currentMetrics,
  )
  return available.length <= MAX_SWEEP_RECIPES
    ? available
    : available
        .sort((a, b) => Number(b.recommended) - Number(a.recommended))
        .slice(0, MAX_SWEEP_RECIPES)
})
const remainingSlots = computed(() =>
  props.workspaceQuota
    ? Math.max(0, props.workspaceQuota.limit - props.workspaceQuota.used)
    : null,
)
const maxSelectable = computed(() =>
  remainingSlots.value === null
    ? recipes.value.length
    : Math.min(recipes.value.length, remainingSlots.value),
)
const quotaInsufficient = computed(
  () => remainingSlots.value !== null && remainingSlots.value < MIN_SWEEP_RECIPES,
)
const quotaCapped = computed(
  () =>
    remainingSlots.value !== null &&
    remainingSlots.value >= MIN_SWEEP_RECIPES &&
    remainingSlots.value < recipes.value.length,
)

function topRecipeIds(limit: number): ClosureRecipe9TId[] {
  if (limit <= 0) return []
  const ordered = [
    ...recipes.value.filter((item) => item.recommended),
    ...recipes.value.filter((item) => !item.recommended),
  ]
  return ordered.slice(0, limit).map((item) => item.id)
}

const selectedIds = ref<ClosureRecipe9TId[]>(topRecipeIds(maxSelectable.value))

watch([maxSelectable, recipes], ([maxCount, available], [, previous]) => {
  // A Hold result can replace a recipe without changing the available count.
  const changed =
    previous.length !== available.length ||
    previous.some((old) => !available.some((item) => item.id === old.id))
  const count = Math.min(maxCount, Math.max(MIN_SWEEP_RECIPES, selectedIds.value.length))
  if (changed || count !== selectedIds.value.length) {
    selectedIds.value = topRecipeIds(count)
  }
})

const selectedRecipes = computed(() =>
  recipes.value.filter((recipe) => selectedIds.value.includes(recipe.id)),
)
const canLaunch = computed(
  () =>
    !readOnly.value &&
    !props.busy &&
    !quotaInsufficient.value &&
    selectedRecipes.value.length >= MIN_SWEEP_RECIPES &&
    selectedRecipes.value.length <= maxSelectable.value,
)

const bestResult = computed(() => pickBestClosureCandidate(props.candidates))

const isSelected = (id: ClosureRecipe9TId) => selectedIds.value.includes(id)

function toggleRecipe(id: ClosureRecipe9TId) {
  if (readOnly.value || props.busy || quotaInsufficient.value) return
  if (selectedIds.value.includes(id)) {
    if (selectedIds.value.length <= MIN_SWEEP_RECIPES) return
    selectedIds.value = selectedIds.value.filter((item) => item !== id)
  } else {
    if (selectedIds.value.length >= maxSelectable.value) return
    selectedIds.value = [...selectedIds.value, id]
  }
}

function selectAll() {
  if (readOnly.value || props.busy || quotaInsufficient.value) return
  selectedIds.value = topRecipeIds(maxSelectable.value)
}

function launch() {
  if (!canLaunch.value) return
  const payload = buildIcs55_9tSweepRequest(selectedRecipes.value, {
    from: props.fromStep,
    prefix: props.sweepPrefix,
    policy: props.toolPolicy,
  })
  emit('launchSweep', payload, selectedRecipes.value)
}

const slackTone = (value?: number | null) =>
  typeof value === 'number' && Number.isFinite(value) ? (value >= 0 ? 'ok' : 'bad') : ''

const drcTone = (value?: number | null) =>
  typeof value === 'number' && Number.isFinite(value) ? (value === 0 ? 'ok' : 'bad') : ''

const boolChip = (value?: boolean | null) =>
  value === true ? 'ok' : value === false ? 'bad' : 'idle'

const statusTone = (status?: string | null) => {
  if (!status) return ''
  const lower = status.toLowerCase()
  if (['succeeded', 'success', 'completed', 'complete'].includes(lower)) return 'ok'
  if (['running', 'queued'].includes(lower)) return 'active'
  if (['failed', 'fail', 'oom_killed', 'timeout', 'cancelled'].includes(lower))
    return 'bad'
  return ''
}
function formatAreaUm2(value?: number | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '—'
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)} mm²`
  return `${Math.round(value).toLocaleString('en-US')} µm²`
}
function formatSlackNs(value?: number | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  const sign = value >= 0 ? '+' : '-'
  return `${sign}${Math.abs(value).toFixed(2)} ns`
}
</script>

<template>
  <section class="ecos-ai card auto-closure" aria-label="ICS55 9T 确定性三配方自动收敛">
    <header class="toolbar between closure-head">
      <div class="stack head-copy">
        <div class="toolbar">
          <span class="badge active">ICS55 9T 确定性收敛</span>
          <span class="badge copper">3 组基准验证配方</span>
        </div>
        <h2>一键 3 配方自动收敛</h2>
        <p class="muted small">
          从
          <code>{{ fromStep }}</code> 派生隔离候选工作区，优先比较签核结果，再核对
          DRC、时序与 QoR。缺失证据时请补齐签核。
        </p>
      </div>
      <div class="toolbar head-actions">
        <button
          v-if="!quotaInsufficient && selectedRecipes.length < maxSelectable"
          type="button"
          :disabled="readOnly || busy"
          @click="selectAll"
        >
          全选 {{ maxSelectable }} 配方
        </button>
        <button
          type="button"
          class="primary launch-btn"
          :disabled="!canLaunch"
          @click="launch"
        >
          <AiIcon name="spark" />
          <span>{{
            busy ? '正在派发配方…' : `一键并发探索（${selectedRecipes.length} 配方）`
          }}</span>
        </button>
      </div>
    </header>

    <p v-if="quotaInsufficient && workspaceQuota" class="error small" role="alert">
      当前项目工作区配额不足（已用 {{ workspaceQuota.used }}/{{
        workspaceQuota.limit
      }}，剩余 {{ remainingSlots }} 个），并发探索至少需要 2
      个空闲工作区。请先清理旧工作区。<slot name="quotaHint" :insufficient="true" />
    </p>
    <p v-else-if="quotaCapped && workspaceQuota" class="notice small" role="status">
      当前项目剩余 {{ remainingSlots }} 个工作区配额（已用 {{ workspaceQuota.used }}/{{
        workspaceQuota.limit
      }}），已自动预选前 {{ maxSelectable }} 组推荐配方。<slot
        name="quotaHint"
        :insufficient="false"
      />
    </p>
    <slot v-if="!quotaInsufficient" name="hint" />
    <p v-if="error" class="error small" role="alert">{{ error }}</p>

    <div class="recipe-cards" role="group" aria-label="ICS55 9T 收敛策略卡片">
      <article
        v-for="recipe in recipes"
        :key="recipe.id"
        class="recipe-card"
        :class="{ selected: isSelected(recipe.id), recommended: recipe.recommended }"
      >
        <div class="toolbar between recipe-top">
          <label class="recipe-toggle">
            <input
              type="checkbox"
              :checked="isSelected(recipe.id)"
              :disabled="
                readOnly ||
                busy ||
                quotaInsufficient ||
                (isSelected(recipe.id) && selectedIds.length <= MIN_SWEEP_RECIPES) ||
                (!isSelected(recipe.id) && selectedIds.length >= maxSelectable)
              "
              :aria-label="`选择配方 ${recipe.title}`"
              @change="toggleRecipe(recipe.id)"
            />
            <strong>{{ recipe.title }}</strong>
          </label>
          <span
            class="badge"
            :class="
              recipe.recommended ? 'ok' : recipe.id === 'timing_9t' ? 'active' : 'copper'
            "
          >
            {{ recipe.badge }}
          </span>
        </div>

        <p
          v-if="recipe.recommended && recipe.recommendReason"
          class="recommend-tag small"
        >
          <AiIcon name="shield" /> 优先推荐 · {{ recipe.recommendReason }}
        </p>

        <p class="small recipe-summary">{{ recipe.summary }}</p>
        <p class="small muted recipe-tradeoff">权衡：{{ recipe.tradeoff }}</p>

        <dl class="param-grid" aria-label="参数覆盖预览">
          <div
            v-for="param in recipe.highlights"
            :key="param.key"
            class="param-chip"
            :title="param.setArg"
          >
            <dt>{{ param.label }}</dt>
            <dd class="mono">{{ param.value }}</dd>
          </div>
        </dl>
      </article>
    </div>

    <div v-if="candidates.length" class="comparison-block stack">
      <div v-if="bestResult" class="winner-banner toolbar between" role="status">
        <div class="toolbar winner-info">
          <span :class="['badge', bestResult.tier === 'signoff_clean' ? 'ok' : 'active']"
            ><AiIcon name="spark" />
            {{
              bestResult.tier === 'signoff_clean' ? '签核通过候选' : '待验证候选'
            }}</span
          >
          <strong class="mono">{{
            bestResult.winner.label || bestResult.winner.workspaceId
          }}</strong>
          <span class="small muted">{{ bestResult.reason }}</span>
        </div>
        <div class="toolbar">
          <button
            v-if="bestResult.winner.workspaceId !== baselineWorkspaceId"
            type="button"
            class="primary btn-compact"
            :disabled="readOnly || settingBaselineId === bestResult.winner.workspaceId"
            @click="emit('setBaseline', bestResult.winner.workspaceId)"
          >
            {{
              settingBaselineId === bestResult.winner.workspaceId
                ? '设置中…'
                : '设为流片基线'
            }}
          </button>
          <button
            v-if="bestResult.tier === 'signoff_clean'"
            type="button"
            class="btn-compact"
            @click="emit('openSignoff', bestResult.winner.workspaceId)"
          >
            <AiIcon name="arrow" /> <slot name="signoffLabel">查看签核</slot>
          </button>
        </div>
      </div>

      <p v-else class="notice small" role="status">
        暂无可比较的已完成候选。可查看运行状态或打开工作区排查失败原因。
      </p>

      <div class="table-wrap">
        <table aria-label="自动收敛候选对比矩阵">
          <thead>
            <tr>
              <th>候选工作区</th>
              <th>状态</th>
              <th class="num-head">Setup WNS</th>
              <th class="num-head">Hold WNS</th>
              <th class="num-head">DRC</th>
              <th>物理洁净</th>
              <th class="num-head">芯片面积</th>
              <th class="num-head">QoR</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="candidate in bestResult?.ranked ?? candidates"
              :key="candidate.workspaceId"
              :class="{
                'row-winner': candidate.workspaceId === bestResult?.winner.workspaceId,
                'row-current': candidate.workspaceId === activeWorkspaceId,
              }"
            >
              <td>
                <div class="candidate-name">
                  <strong class="mono">{{
                    candidate.label || candidate.workspaceId
                  }}</strong>
                  <div class="toolbar candidate-tags">
                    <span
                      v-if="candidate.workspaceId === bestResult?.winner.workspaceId"
                      class="badge active"
                      >{{
                        bestResult?.tier === 'signoff_clean'
                          ? '签核通过候选'
                          : '待验证候选'
                      }}</span
                    >
                    <span
                      v-if="candidate.workspaceId === baselineWorkspaceId"
                      class="badge active"
                      >当前基线</span
                    >
                  </div>
                </div>
              </td>
              <td>
                <span class="badge" :class="statusTone(candidate.status)">
                  <slot name="status" :status="candidate.status">{{
                    candidate.status || '待运行'
                  }}</slot>
                </span>
              </td>
              <td class="num" :class="slackTone(candidate.setupWnsNs)">
                {{ formatSlackNs(candidate.setupWnsNs) }}
              </td>
              <td class="num" :class="slackTone(candidate.holdWnsNs)">
                {{ formatSlackNs(candidate.holdWnsNs) }}
              </td>
              <td class="num" :class="drcTone(candidate.drcCount)">
                {{ candidate.drcCount ?? '—' }}
              </td>
              <td>
                <div class="mini-checks">
                  <span class="mini-dot" :class="boolChip(candidate.lvsClean)" title="LVS"
                    >LVS</span
                  >
                  <span
                    class="mini-dot"
                    :class="boolChip(candidate.antennaClean)"
                    title="Antenna"
                    >ANT</span
                  >
                  <span
                    class="mini-dot"
                    :class="boolChip(candidate.lecPassed)"
                    title="LEC"
                    >LEC</span
                  >
                </div>
              </td>
              <td class="num">{{ formatAreaUm2(candidate.dieAreaUm2) }}</td>
              <td class="num">
                {{ candidate.qorScore != null ? candidate.qorScore.toFixed(1) : '—' }}
              </td>
              <td>
                <div class="toolbar row-actions">
                  <button
                    type="button"
                    class="btn-compact"
                    :disabled="
                      readOnly ||
                      isExcludedClosureCandidate(candidate) ||
                      candidate.workspaceId === baselineWorkspaceId ||
                      settingBaselineId === candidate.workspaceId
                    "
                    @click="emit('setBaseline', candidate.workspaceId)"
                  >
                    {{
                      candidate.workspaceId === baselineWorkspaceId
                        ? '已为基线'
                        : '设为流片基线'
                    }}
                  </button>
                  <button
                    type="button"
                    class="btn-compact"
                    @click="emit('openWorkspace', candidate.workspaceId)"
                  >
                    查看
                  </button>
                  <button
                    v-if="showLayoutAction"
                    type="button"
                    class="btn-compact"
                    @click="emit('openLayout', candidate.workspaceId)"
                  >
                    查看版图
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </section>
</template>

<style scoped src="./card.css"></style>
<style scoped>
.toolbar,
.badge {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  flex-wrap: wrap;
}
.between {
  justify-content: space-between;
}
.stack {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.6rem;
}
h2 {
  font-size: 1.1rem;
}
.small,
.badge,
table {
  font-size: 0.8rem;
}
.muted,
.badge {
  color: var(--ecos-ai-text-muted);
}
.badge {
  padding: 0.15rem 0.5rem;
  background: var(--ecos-ai-surface-alt);
  border-radius: 1rem;
  font-weight: 600;
}
.badge.ok {
  color: var(--ecos-ai-success);
}
.badge.bad {
  color: var(--ecos-ai-danger);
}
.badge.active {
  color: var(--ecos-ai-accent);
}
.notice {
  color: var(--ecos-ai-warn);
}
.recipe-card {
  border: 1px solid var(--ecos-ai-border);
  border-radius: var(--ecos-ai-radius);
}
input {
  accent-color: var(--ecos-ai-accent);
}
.mono {
  font-family: var(--ecos-ai-font-mono);
}
.table-wrap {
  overflow: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  white-space: nowrap;
  text-align: left;
  font-variant-numeric: tabular-nums;
}
td,
th {
  padding: 0.5rem;
  border-bottom: 1px solid var(--ecos-ai-border);
}
.row-current td:first-child {
  box-shadow: inset 3px 0 var(--ecos-ai-accent);
}

.head-copy {
  gap: 0.35rem;
  max-width: 44rem;
}
.head-copy h2,
.head-copy p,
.recipe-summary,
.recipe-tradeoff,
.recommend-tag {
  margin: 0;
}
.launch-btn {
  min-height: 2.55rem;
  padding-inline: 1rem;
}
.recipe-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
  gap: 0.85rem;
}
.recipe-card {
  display: grid;
  align-content: start;
  gap: 0.55rem;
  padding: 0.95rem;
  opacity: 0.72;
}
.recipe-card.selected {
  opacity: 1;
  border-color: color-mix(in srgb, var(--ecos-ai-accent) 46%, var(--ecos-ai-border));
}
.recipe-card.recommended.selected {
  border-color: color-mix(in srgb, var(--ecos-ai-success) 48%, var(--ecos-ai-border));
}
.recipe-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  cursor: pointer;
}
.recipe-toggle strong {
  margin: 0;
  font-size: 0.94rem;
}
.recommend-tag {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  color: var(--ecos-ai-success);
  font-weight: 600;
}
.recipe-tradeoff {
  border-inline-start: 2px solid var(--ecos-ai-warn);
  padding-inline-start: 0.5rem;
}
.param-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.4rem;
  margin: 0.15rem 0 0;
}
.param-chip {
  display: grid;
  gap: 0.1rem;
  padding: 0.38rem 0.5rem;
  border-radius: var(--ecos-ai-radius);
  background: var(--ecos-ai-surface-alt);
  border: 1px solid var(--ecos-ai-border);
}
.param-chip dt {
  font-size: 0.68rem;
  color: var(--ecos-ai-text-muted);
}
.param-chip dd {
  margin: 0;
  font-size: 0.82rem;
  font-weight: 680;
  color: var(--ecos-ai-text);
}
.winner-banner {
  padding: 0.75rem 0.95rem;
  border-radius: var(--ecos-ai-radius);
  background: var(--ecos-ai-surface-alt);
  border: 1px solid color-mix(in srgb, var(--ecos-ai-accent) 45%, transparent);
}
.candidate-name {
  display: grid;
  gap: 0.25rem;
}
.candidate-tags {
  gap: 0.3rem;
}
.num-head,
td.num {
  text-align: right;
  white-space: nowrap;
}
td.num.ok {
  color: var(--ecos-ai-success);
  font-weight: 650;
}
td.num.bad {
  color: var(--ecos-ai-danger);
  font-weight: 650;
}
.row-winner {
  background: color-mix(in srgb, var(--ecos-ai-surface-alt) 38%, transparent);
}
.mini-checks {
  display: inline-flex;
  gap: 0.25rem;
}
.mini-dot {
  font: 650 0.66rem/1 var(--ecos-ai-font-mono);
  padding: 0.2rem 0.35rem;
  border-radius: 0.3rem;
  background: var(--ecos-ai-surface-alt);
  color: var(--ecos-ai-text-muted);
  border: 1px solid var(--ecos-ai-border);
}
.mini-dot.ok {
  color: var(--ecos-ai-success);
  background: var(--ecos-ai-surface-alt);
  border-color: color-mix(in srgb, var(--ecos-ai-success) 42%, transparent);
}
.mini-dot.bad {
  color: var(--ecos-ai-danger);
  background: var(--ecos-ai-surface-alt);
  border-color: color-mix(in srgb, var(--ecos-ai-danger) 45%, transparent);
}
.btn-compact {
  min-height: 1.9rem;
  padding: 0.2rem 0.55rem;
  font-size: 0.76rem;
}
.row-actions {
  flex-wrap: nowrap;
}
</style>
