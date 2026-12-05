<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import {
  isAbsoluteLocalPath,
  joinLocalPath,
  normalizeLocalPath,
  type EccRuntimeOperation,
  type StudioSourcesApi,
} from '@ecos-studio/shared'
import { studioSourcesApi } from '@/api/studioSources'
import BackendLiveLogDock from '@/components/workbench/BackendLiveLogDock.vue'
import { filterFlowLog, type FlowLogSeverity } from '@/components/workbench/flowLogFilter'
import {
  matchingFlowLogSegments,
  selectedFlowLogSegment,
} from '@/components/workbench/flowLogSelection'
import type { FlowLogViewProps } from '@/composables/useBackendFlowLogs'
import WorkbenchRunHistory from './WorkbenchRunHistory.vue'
import { extractLogSourceLinks, type LogSourceLocation } from './logSourceLinks'
import { useWorkbenchI18n } from './workbenchV2I18n'
import {
  computeStepLogDiff,
  searchAllStepLogs,
  stepLogKey,
  useWorkbenchLogI18n,
} from './workbenchLogTools'

const props = defineProps<{
  step?: string
  steps: string[]
  flowSteps?: string[]
  projectRoot?: string
  baselineWorkspaceId?: string
  baselineWorkspacePath?: string
  logView: FlowLogViewProps
  selectedRun?: EccRuntimeOperation
  historyLog: string
  logLoading: boolean
  runs: EccRuntimeOperation[]
}>()
const emit = defineEmits<{
  'select-step': [step: string]
  'open-source': [location: LogSourceLocation]
  log: [run: EccRuntimeOperation]
}>()
const { w } = useWorkbenchI18n()
const t = useWorkbenchLogI18n()
const mode = ref<'current' | 'search' | 'diff'>('current')
const severity = ref<FlowLogSeverity>('all')
const filters = { all: 'all', errors: 'logErrors', warnings: 'logWarnings' } as const
const searchSelection = ref<{ stepName: string; tool: string }>()
const currentLogView = computed(() => {
  if (!props.step) return props.logView
  const matching = matchingFlowLogSegments(props.logView.segments, props.step)
  const selected = matching.find(
    (item) =>
      searchSelection.value && stepLogKey(item) === stepLogKey(searchSelection.value),
  )
  return {
    ...props.logView,
    activeStepName: props.step,
    segments: selected ? [selected] : matching,
  }
})
const content = computed(() => {
  if (props.selectedRun) return props.historyLog
  const { segments, activeStepName, contentByKey } = currentLogView.value
  const segment =
    selectedFlowLogSegment(segments, activeStepName) ??
    segments.find((item) => item.live) ??
    segments[0]
  return segment ? (contentByKey[stepLogKey(segment)] ?? '') : ''
})
const filtered = computed(() =>
  filterFlowLog(content.value, {
    severity: severity.value,
    query: '',
    regex: false,
    collapseDividers: false,
  }),
)
const links = computed(() => extractLogSourceLinks(filtered.value.text))

const searchInput = ref('')
const submittedQuery = ref('')
const searchAttempt = ref(0)
const regex = ref(false)
const searchSeverity = ref<FlowLogSeverity>('all')
const searchResult = shallowRef<ReturnType<typeof searchAllStepLogs>>()
const searching = ref(false)
const searchFailed = ref(false)

function submitSearch() {
  submittedQuery.value = searchInput.value
  searchAttempt.value++
}

watch(
  [
    mode,
    submittedQuery,
    searchAttempt,
    regex,
    searchSeverity,
    () => props.logView.loading,
  ],
  async ([view, query, , useRegex, filter, loading], _, onCleanup) => {
    let active = true
    onCleanup(() => {
      active = false
    })
    searchResult.value = undefined
    searchFailed.value = false
    searching.value = false
    if (view !== 'search' || !query.trim()) return
    const options = { query, regex: useRegex, severity: filter }
    const pending = searchAllStepLogs([], {}, options)
    if (pending.regexError) {
      searchResult.value = pending
      return
    }
    searching.value = true
    if (loading) return
    const segments = [...props.logView.segments]
    for (const segment of segments) {
      if (!active) return
      if (
        segment.contentComplete ||
        (segment.live && stepLogKey(segment) in props.logView.contentByKey)
      )
        continue
      if (segment.missing && !segment.logPath) continue
      const loaded = await props.logView.ensureContent(segment).catch(() => false)
      if (active && !loaded) searchFailed.value = true
    }
    if (!active) return
    searchResult.value = searchAllStepLogs(
      props.logView.segments,
      props.logView.contentByKey,
      options,
    )
    searching.value = false
  },
)

function openMatch(stepName: string, tool: string) {
  searchSelection.value = { stepName, tool }
  severity.value = 'all'
  emit('select-step', stepName)
  mode.value = 'current'
}

const baselinePath = computed(() => {
  const { baselineWorkspacePath: path, projectRoot } = props
  return path && projectRoot && !isAbsoluteLocalPath(path)
    ? joinLocalPath(projectRoot, path)
    : path
})
const selfBaseline = computed(() =>
  Boolean(
    baselinePath.value &&
    props.logView.workspacePath &&
    normalizeLocalPath(baselinePath.value) ===
      normalizeLocalPath(props.logView.workspacePath),
  ),
)
const diffAvailable = computed(() =>
  Boolean(
    props.projectRoot &&
    baselinePath.value &&
    props.logView.workspacePath &&
    !selfBaseline.value,
  ),
)
const diffSteps = computed(() => [
  ...new Set([...props.steps, ...(props.flowSteps ?? [])]),
])
const chosenDiffStep = ref('')
const diffStep = computed(
  () =>
    chosenDiffStep.value ||
    props.step ||
    props.logView.activeStepName ||
    diffSteps.value[0] ||
    '',
)
const diffSegment = computed(() =>
  selectedFlowLogSegment(props.logView.segments, diffStep.value),
)
const diffSegmentKey = computed(() => diffSegment.value && stepLogKey(diffSegment.value))
const ignoreTimestamps = ref(true)
type BaselineLog = Awaited<ReturnType<StudioSourcesApi['readWorkspaceStepLog']>>
const baselineLog = shallowRef<BaselineLog>()
const diffLoading = ref(false)
const diffError = ref(false)
const currentDiffLog = computed(() => {
  const key = diffSegmentKey.value
  return key ? props.logView.contentByKey[key] : undefined
})
const logDiff = computed(() => {
  if (!baselineLog.value?.found || currentDiffLog.value === undefined) return undefined
  const baselineContent = baselineLog.value.content
  const before = baselineLog.value.truncated
    ? baselineContent.slice(baselineContent.indexOf('\n') + 1)
    : baselineContent
  const after = currentDiffLog.value
  // The live log viewer inserts a preview notice before capped file content.
  const start =
    diffSegment.value?.truncated && after.startsWith('… Log truncated')
      ? after.indexOf('\n\n') + 2
      : 0
  return computeStepLogDiff(before, after.slice(start), {
    ignoreTimestamps: ignoreTimestamps.value,
    baselineWorkspacePath: baselinePath.value,
    currentWorkspacePath: props.logView.workspacePath,
    contextLines: 2,
  })
})

watch(
  [
    mode,
    diffAvailable,
    diffStep,
    diffSegmentKey,
    () => props.baselineWorkspacePath,
    () => props.projectRoot,
    () => props.logView.workspacePath,
  ],
  async ([view, available, stepName, , workspacePath, projectRoot], _, onCleanup) => {
    let active = true
    onCleanup(() => {
      active = false
    })
    baselineLog.value = undefined
    diffLoading.value = false
    diffError.value = false
    if (view !== 'diff' || !available || !stepName || !workspacePath || !projectRoot)
      return
    diffLoading.value = true
    try {
      const segment = diffSegment.value
      const needsContent =
        segment &&
        !segment.contentComplete &&
        (segment.logPath || !segment.missing) &&
        (!segment.live || currentDiffLog.value === undefined)
      const [baseline, loaded] = await Promise.all([
        studioSourcesApi.readWorkspaceStepLog({
          projectRoot,
          workspacePath,
          stepName,
          tool: segment?.tool || undefined,
        }),
        needsContent ? props.logView.ensureContent(segment) : true,
      ])
      if (active) {
        baselineLog.value = baseline
        diffError.value =
          !loaded && currentDiffLog.value === undefined && Boolean(props.logView.error)
      }
    } catch {
      if (active) diffError.value = true
    } finally {
      if (active) diffLoading.value = false
    }
  },
)

watch(diffAvailable, (available) => {
  if (!available && mode.value === 'diff') mode.value = 'current'
})
watch(
  () => props.logView.workspacePath,
  () => {
    mode.value = 'current'
    searchSelection.value = undefined
    searchInput.value = ''
    submittedQuery.value = ''
    chosenDiffStep.value = ''
  },
)
watch(
  () => props.step,
  (step) => {
    if (searchSelection.value?.stepName !== step) searchSelection.value = undefined
  },
)

function selectStep(event: Event) {
  searchSelection.value = undefined
  emit('select-step', (event.target as HTMLSelectElement).value)
}
</script>

<template>
  <section class="workbench-body wb-stack full-logs" :aria-label="w('logs')">
    <div class="wb-row log-toolbar">
      <div class="log-modes" role="group" :aria-label="t('modes')">
        <button
          type="button"
          :aria-pressed="mode === 'current'"
          @click="mode = 'current'"
        >
          {{ t('current') }}
        </button>
        <button type="button" :aria-pressed="mode === 'search'" @click="mode = 'search'">
          {{ t('search') }}
        </button>
        <button
          v-if="diffAvailable || selfBaseline"
          type="button"
          :aria-pressed="mode === 'diff'"
          :disabled="selfBaseline"
          :title="selfBaseline ? t('selfBaseline') : undefined"
          :aria-description="selfBaseline ? t('selfBaseline') : undefined"
          @click="mode = 'diff'"
        >
          {{ t('diff') }}
        </button>
      </div>
      <template v-if="mode === 'current'">
        <label class="wb-row">
          {{ w('logStep') }}
          <select class="wb-input" :value="step ?? ''" @change="selectStep">
            <option value="">{{ w('allLiveLogs') }}</option>
            <option v-for="item in steps" :key="item" :value="item">{{ item }}</option>
          </select>
        </label>
        <button v-if="selectedRun" class="wb-button" @click="emit('select-step', '')">
          {{ w('allLiveLogs') }}
        </button>
        <button
          v-for="(label, kind) in filters"
          :key="kind"
          class="wb-button"
          :aria-pressed="severity === kind"
          @click="severity = kind"
        >
          {{ w(label) }}
          <span v-if="kind === 'errors'">{{ filtered.stats.errorCount }}</span>
          <span v-if="kind === 'warnings'">{{ filtered.stats.warningCount }}</span>
        </button>
      </template>
    </div>
    <template v-if="mode === 'current'">
      <div v-if="links.length" class="wb-row source-links">
        <span class="wb-muted">{{ w('foundInLog') }}</span>
        <button
          v-for="link in links"
          :key="`${link.file}:${link.line}`"
          class="wb-button font-mono-tech"
          @click="emit('open-source', link)"
        >
          {{ link.file }}:{{ link.line }} → {{ w('jumpToSource') }}
        </button>
      </div>
      <div v-if="selectedRun" class="tech-card wb-card">
        <p v-if="logLoading" role="status">{{ w('loadingRunLog') }}</p>
        <pre v-else class="wb-log font-mono-tech">{{ filtered.text || w('empty') }}</pre>
      </div>
      <BackendLiveLogDock
        v-else
        :key="step ?? 'live'"
        v-model:severity="severity"
        inline
        v-bind="currentLogView"
      />
      <WorkbenchRunHistory
        v-if="runs.length"
        :runs="runs"
        :current="selectedRun?.operationId"
        @log="emit('log', $event)"
      />
    </template>

    <template v-else-if="mode === 'search'">
      <form class="wb-row" @submit.prevent="submitSearch">
        <input
          v-model="searchInput"
          class="wb-input log-search-input"
          type="search"
          maxlength="512"
          :aria-label="t('searchInput')"
          :placeholder="t('searchInput')"
        />
        <button
          type="button"
          class="wb-button font-mono-tech"
          :title="t('regex')"
          :aria-label="t('regex')"
          :aria-pressed="regex"
          @click="regex = !regex"
        >
          .*
        </button>
        <select v-model="searchSeverity" class="wb-input" :aria-label="t('severity')">
          <option v-for="(label, kind) in filters" :key="kind" :value="kind">
            {{ w(label) }}
          </option>
        </select>
        <button type="submit" class="wb-button">{{ t('searchAction') }}</button>
      </form>
      <p v-if="searching" class="wb-muted" role="status">{{ t('searching') }}</p>
      <p v-if="searchFailed" class="wb-muted" role="status">{{ t('failedSearch') }}</p>
      <template v-if="searchResult">
        <p v-if="searchResult.regexError" class="wb-muted" role="alert">
          {{ t(searchResult.regexError) }}
        </p>
        <p v-else-if="!searchResult.matchCount" class="wb-muted" role="status">
          {{ t('noMatches') }}
        </p>
        <p v-if="searchResult.truncated" class="wb-muted" role="status">
          {{ t('partialSearch') }}
        </p>
        <div v-if="searchResult.groups.length" class="log-results">
          <section v-for="group in searchResult.groups" :key="stepLogKey(group)">
            <h3>
              {{ group.stepName }}
              <span class="wb-muted">{{ group.tool }} · {{ group.matchCount }}</span>
            </h3>
            <ul>
              <li
                v-for="match in group.matches"
                :key="match.lineNumber"
                class="log-result"
              >
                <button
                  type="button"
                  class="log-match font-mono-tech"
                  :class="`log-tone-${match.severity}`"
                  @click="openMatch(group.stepName, group.tool)"
                >
                  <span class="wb-muted">{{ match.lineNumber }}</span> {{ match.text }}
                </button>
                <button
                  v-if="match.sourceLink"
                  type="button"
                  class="wb-button font-mono-tech"
                  :title="w('jumpToSource')"
                  @click="emit('open-source', match.sourceLink)"
                >
                  {{ match.sourceLink.file }}:{{ match.sourceLink.line }} ↗
                </button>
              </li>
            </ul>
          </section>
        </div>
      </template>
    </template>

    <template v-else>
      <div class="wb-row">
        <label class="wb-row">
          {{ w('logStep') }}
          <select
            class="wb-input"
            :value="diffStep"
            @change="chosenDiffStep = ($event.target as HTMLSelectElement).value"
          >
            <option v-for="item in diffSteps" :key="item" :value="item">
              {{ item }}
            </option>
          </select>
        </label>
        <label class="wb-row">
          <input v-model="ignoreTimestamps" type="checkbox" />
          {{ t('ignoreTimestamps') }}
        </label>
        <span v-if="baselineWorkspaceId" class="wb-muted"
          >{{ t('baseline') }} {{ baselineWorkspaceId }}</span
        >
        <span v-if="logDiff && !diffLoading" class="diff-summary font-mono-tech">
          <span class="log-tone-success">+{{ logDiff.added }}</span>
          /
          <span class="log-tone-error">-{{ logDiff.removed }}</span>
        </span>
      </div>
      <p v-if="diffLoading" class="wb-muted" role="status">{{ t('loadingDiff') }}</p>
      <p v-else-if="diffError" class="wb-muted" role="alert">{{ t('failedDiff') }}</p>
      <p v-else-if="currentDiffLog === undefined" class="wb-muted" role="status">
        {{ t('missingCurrent') }}
      </p>
      <p v-else-if="!baselineLog?.found" class="wb-muted" role="status">
        {{ t('missingBaseline') }}
      </p>
      <template v-else-if="logDiff">
        <p
          v-if="logDiff.truncated || baselineLog.truncated || diffSegment?.truncated"
          class="wb-muted"
          role="status"
        >
          {{ t('partialDiff') }}
        </p>
        <p v-if="!logDiff.hunks.length" class="wb-muted" role="status">
          {{ t('noChanges') }}
        </p>
        <div v-else class="log-diff font-mono-tech">
          <div v-for="hunk in logDiff.hunks" :key="`${hunk.oldStart}:${hunk.newStart}`">
            <div class="diff-hunk wb-muted">
              @@ -{{ hunk.oldStart }},{{ hunk.oldCount }} +{{ hunk.newStart }},{{
                hunk.newCount
              }}
              @@
            </div>
            <div
              v-for="(line, index) in hunk.lines"
              :key="index"
              class="diff-line"
              :class="{
                'diff-added': line.kind === '+',
                'diff-removed': line.kind === '-',
              }"
            >
              {{ line.kind }} {{ line.text }}
            </div>
          </div>
        </div>
      </template>
    </template>
  </section>
</template>

<style scoped>
.log-toolbar {
  flex-wrap: wrap;
}
.log-modes {
  display: inline-flex;
  border: 1px solid var(--border-color);
  border-radius: 5px;
  overflow: hidden;
}
.log-modes button {
  padding: 4px 9px;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.log-modes button + button {
  border-inline-start: 1px solid var(--border-color);
}
.log-modes button[aria-pressed='true'] {
  background: var(--bg-secondary);
  font-weight: 600;
}
.log-modes button:focus-visible {
  outline-offset: -2px;
}
.log-modes button:disabled {
  opacity: 0.55;
  cursor: default;
}
.log-search-input {
  width: min(420px, 45vw);
}
.log-results,
.log-diff {
  max-height: 62vh;
  overflow: auto;
}
.log-results h3,
.diff-hunk {
  padding: 5px 8px;
  background: var(--bg-secondary);
  border-block: 1px solid var(--border-color);
}
.log-results h3 {
  margin: 0;
  font-size: inherit;
}
.log-results ul {
  list-style: none;
  padding: 0;
  margin: 0;
}
.log-result {
  display: flex;
  align-items: center;
  border-bottom: 1px solid var(--border-color);
}
.log-match {
  min-width: 0;
  flex: 1;
  padding: 5px 8px;
  border: 0;
  text-align: start;
  color: inherit;
  background: transparent;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  cursor: pointer;
}
.log-match:hover {
  background: var(--bg-secondary);
}
.log-result > .wb-button {
  max-width: 40%;
  overflow-wrap: anywhere;
}
.log-diff {
  border: 1px solid var(--border-color);
}
.diff-line,
.diff-hunk {
  padding-inline: 8px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.log-tone-success,
.diff-added {
  color: var(--success-color);
}
.log-tone-error,
.diff-removed {
  color: var(--danger-color);
}
.log-tone-warning {
  color: var(--warning-color);
}
.diff-added {
  background: color-mix(in srgb, var(--success-color) 12%, transparent);
}
.diff-removed {
  background: color-mix(in srgb, var(--danger-color) 12%, transparent);
}

.source-links {
  max-height: 96px;
  overflow: auto;
}
.source-links button {
  min-width: 0;
  overflow-wrap: anywhere;
}
.full-logs :deep(.flow-log-panel:not(.is-collapsed)) {
  height: max(45vh, 330px);
}
.full-logs :deep(.wb-log) {
  max-height: 65vh;
}
</style>
