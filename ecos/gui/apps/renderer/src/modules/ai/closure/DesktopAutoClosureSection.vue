<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { AiAutoClosurePanel } from '@ecos/ai-ui'
import type {
  AutoClosurePreset9T,
  AutoClosureSweepPayload,
  ClosureRecipeMetrics,
} from '@ecos/ai-core/closure'
import type {
  DesktopAutoClosureStatusResult,
  DesktopClosureCandidate,
} from '@ecos-studio/shared'
import { aiWorkspaceApi } from '@/api/aiWorkspace'
import { useCopilotStore } from '@/stores/copilotStore'
import { shouldRecommendClosure } from './closureRecommendation'

const props = defineProps<{
  projectRoot?: string
  workspaceId?: string
  metrics?: ClosureRecipeMetrics
  coreUtil?: number | null
  overflow?: number | null
  standalone?: boolean
}>()
const emit = defineEmits<{
  openWorkspace: [id: string, signoff?: boolean]
  refresh: []
}>()
const store = useCopilotStore()
const policy = computed(() => store.status?.config.policy ?? 'candidate')
const disclosureOpen = ref(false)
const expanded = computed(() => Boolean(props.standalone || disclosureOpen.value))
const status = shallowRef<DesktopAutoClosureStatusResult>()
const busy = ref(false)
const promoting = ref<string>()
const error = ref('')
const needsClosure = computed(() =>
  shouldRecommendClosure(props.metrics, props.coreUtil, props.overflow),
)
const recommended = computed(
  () => needsClosure.value && store.experienceMode === 'beginner',
)
const rows = computed(() => status.value?.candidates ?? [])
const prefix = computed(() => {
  let prefix = 'closure_9t'
  let n = 1
  while (
    rows.value.some(
      (c) =>
        c.workspaceId === prefix + '_' + c.recipe ||
        c.workspaceId === 'cand_' + prefix + '_' + c.recipe,
    )
  ) {
    prefix = 'closure_9t_' + ++n
  }
  return prefix
})
// Only rank completed, feasible reports. Running and failed jobs stay accessible separately.
function eligible(c: DesktopClosureCandidate) {
  return (
    ['success', 'warning'].includes(c.status) &&
    c.feasibility === 'PASS' &&
    c.score !== null
  )
}
const candidates = computed(() =>
  rows.value.filter(eligible).map((c) => ({
    workspaceId: c.workspaceId,
    recipeId: c.recipe,
    status: c.status,
    setupWnsNs: c.wns,
    dieAreaUm2: c.area,
    qorScore: c.score,
    drcCount: c.drcCount,
  })),
)
const pending = computed(() => rows.value.filter((c) => !eligible(c)))
let generation = 0
let timer: ReturnType<typeof setTimeout> | undefined
function invalidate() {
  generation++
  clearTimeout(timer)
}
onMounted(() => {
  if (!store.status) void store.refresh()
})
onUnmounted(invalidate)
async function request(
  task: (root: string) => Promise<DesktopAutoClosureStatusResult | void>,
  kind: 'refresh' | 'write' | 'viewer',
  baseline?: string,
) {
  const root = props.projectRoot
  if (!root || busy.value) return
  invalidate()
  const version = generation
  busy.value = kind !== 'refresh'
  promoting.value = baseline
  error.value = ''
  try {
    const next = await task(root)
    if (version !== generation) return
    if (next) status.value = next
    if (kind === 'write') emit('refresh')
  } catch (e) {
    if (version === generation) error.value = e instanceof Error ? e.message : String(e)
  } finally {
    if (version === generation) {
      busy.value = false
      promoting.value = undefined
      if (
        expanded.value &&
        !error.value &&
        rows.value.some((c) =>
          ['running', 'in_progress', 'not_started'].includes(c.status),
        )
      )
        timer = setTimeout(refresh, 4000)
    }
  }
}
function refresh() {
  return request(
    (projectRoot) => aiWorkspaceApi.autoClosureStatus({ projectRoot }),
    'refresh',
  )
}
watch(
  () => props.projectRoot,
  () => {
    invalidate()
    busy.value = false
    status.value = undefined
    error.value = ''
    disclosureOpen.value = false
  },
)
watch(
  () => store.experienceMode,
  (mode) => {
    if (mode === 'expert') disclosureOpen.value = false
  },
)
watch(
  [() => props.projectRoot, recommended],
  ([root, recommend]) => {
    if (root && recommend) disclosureOpen.value = true
  },
  { immediate: true },
)
watch(
  [expanded, () => props.projectRoot],
  ([open]) => {
    if (open) void refresh()
    else clearTimeout(timer)
  },
  { immediate: true },
)
function launch(payload: AutoClosureSweepPayload, recipes: AutoClosurePreset9T[]) {
  const selectedPolicy = policy.value
  if (selectedPolicy === 'read-only') return
  return request(
    (projectRoot) =>
      aiWorkspaceApi.launchAutoClosure({
        projectRoot,
        prefix: payload.prefix,
        policy: selectedPolicy,
        recipes: recipes.map((r) => r.id),
        ...(props.workspaceId
          ? { sourceWorkspaceId: props.workspaceId }
          : { coreUtil: props.coreUtil }),
      }),
    'write',
  )
}
function promote(workspaceId: string) {
  return request(
    (projectRoot) => aiWorkspaceApi.selectBaseline({ projectRoot, workspaceId }),
    'write',
    workspaceId,
  )
}
function layout(workspaceId: string) {
  return request(async (projectRoot) => {
    await aiWorkspaceApi.openCandidate({ projectRoot, workspaceId })
  }, 'viewer')
}
</script>
<template>
  <section class="closure-section">
    <div class="wb-row">
      <button
        v-if="projectRoot && !standalone"
        class="wb-button"
        :aria-expanded="expanded"
        @click="disclosureOpen = !disclosureOpen"
      >
        <i :class="expanded ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'" />
        {{ ui('ICS55 9T 自动收敛') }} {{ needsClosure ? ui('· 建议探索配方') : '' }}
      </button>
      <template v-if="expanded && projectRoot">
        <button class="wb-button" :disabled="busy" @click="refresh">
          {{ ui('刷新候选') }}
        </button>
        <button
          v-if="status?.bestWorkspaceId"
          class="wb-button"
          :disabled="busy"
          @click="layout(status.bestWorkspaceId)"
        >
          {{ ui('用版图视图打开最优版图') }}
        </button>
        <button
          v-if="
            policy === 'read-only' &&
            status?.bestWorkspaceId &&
            status.bestWorkspaceId !== status.baselineWorkspaceId
          "
          class="wb-button"
          :disabled="busy || promoting === status.bestWorkspaceId"
          @click="promote(status.bestWorkspaceId)"
        >
          {{ promoting === status.bestWorkspaceId ? ui('设置中…') : ui('设为基线') }}
        </button>
        <template v-if="policy === 'read-only'">
          <button class="wb-button" @click="store.openSettings()">
            {{ ui('切换权限设置') }}
          </button>
          <span class="wb-muted">{{
            ui('在高级设置的 ECC 权限中选择「候选」或「工作区写入」。')
          }}</span>
        </template>
        <span v-else class="wb-muted">{{ ui('并发探索权限：') }}{{ policy }}</span>
      </template>
    </div>
    <template v-if="expanded && projectRoot">
      <div v-if="pending.length" class="wb-row">
        <button
          v-for="row in pending"
          :key="row.workspaceId"
          class="wb-button"
          :disabled="row.status === 'missing'"
          @click="emit('openWorkspace', row.workspaceId)"
        >
          {{ row.workspaceId }} · {{ row.status }} {{ row.feasibility }}
        </button>
      </div>
      <AiAutoClosurePanel
        :workspace-quota="null"
        :show-layout-action="true"
        :tool-policy="policy"
        :current-params="{ coreUtil }"
        :current-metrics="metrics"
        :active-workspace-id="workspaceId"
        :candidates="candidates"
        :baseline-workspace-id="status?.baselineWorkspaceId"
        :sweep-prefix="prefix"
        :busy="busy"
        :setting-baseline-id="promoting"
        :error="error"
        @launch-sweep="launch"
        @set-baseline="promote"
        @open-layout="layout"
        @open-workspace="emit('openWorkspace', $event)"
        @open-signoff="emit('openWorkspace', $event, true)"
      />
    </template>
  </section>
</template>
<style scoped>
.closure-section {
  flex: none;
  display: grid;
  gap: 6px;
  padding: 5px 0;
  font-size: 12px;
  --accent-soft: color-mix(in srgb, var(--accent-color) 10%, var(--bg-secondary));
}
</style>
