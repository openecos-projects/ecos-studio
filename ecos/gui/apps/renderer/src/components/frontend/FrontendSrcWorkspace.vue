<template>
  <div class="frontend-workspace src-workspace-clean">
    <section class="source-layout source-layout-clean">
      <aside class="source-list">
        <section v-if="finding" class="review-context" aria-label="Review finding">
          <button
            type="button"
            :disabled="editor?.isDirty || editor?.busy"
            @click="$emit('back-to-review')"
          >
            <i aria-hidden="true" class="ri-arrow-left-line"></i> Back to diagnostics
          </button>
          <small v-if="editor?.isDirty">Save your edits before returning.</small>
          <FrontendReviewFinding :issue="finding"
            ><small>Last review · {{ finding.location }}</small></FrontendReviewFinding
          >
        </section>
        <FrontendFileTabs
          v-if="genericRtl && !finding"
          v-model="view"
          workspace
          :pending="manager?.pending"
        />
        <template v-if="genericRtl">
          <p v-if="loading && !finding && view !== 'sources'" class="search-status">
            Reading inputs…
          </p>
          <p
            v-else-if="error && !finding && view !== 'sources'"
            class="search-status"
            role="alert"
          >
            {{ error }} <button @click="loadInputs">Retry</button>
          </p>
          <template v-else-if="inputs">
            <FrontendSourceManager
              v-show="view === 'files' && !finding"
              ref="manager"
              :key="inputs.selection?.revision ?? inputs.root"
              :inputs="inputs"
              :active="artifact || activeSource?.path"
              compact
              :blocked="inputsBlocked || editor?.isDirty || editor?.busy"
              @select="openInput"
              @preview="artifact = $event"
              @saved="saved"
              @restored="editor?.reloadSource?.()"
            />
            <FrontendInputTree
              v-show="view === 'inputs' && !finding"
              :inputs="inputs"
              :active="activeSource?.path"
              compact
              @select="openInput"
            />
          </template>
        </template>
        <template v-if="!genericRtl || finding || view === 'sources'">
          <header class="source-search">
            <input
              v-model="query"
              type="search"
              maxlength="200"
              :placeholder="t('frontendSourceSearch')"
              :aria-label="t('frontendSourceSearch')"
            />
            <label
              ><input v-model="searchContents" type="checkbox" />
              {{ t('frontendSourceSearchInFiles') }}</label
            >
          </header>
          <div class="source-list-body">
            <template v-if="searchContents && term">
              <p v-if="searching" class="search-status" role="status">
                {{ t('frontendSourceSearching') }}
              </p>
              <button
                v-for="match in matches"
                :key="`${match.item.path}:${match.line}`"
                type="button"
                class="source-row"
                :disabled="!!finding && (editor?.isDirty || editor?.busy)"
                :title="match.item.path"
                @click="
                  $emit('open-source', match.item, {
                    line: match.line,
                    column: match.column,
                  })
                "
              >
                <span>
                  <strong>{{ sourceDisplayName(match.item) }}:{{ match.line }}</strong>
                  <small>{{ match.excerpt }}</small>
                </span>
              </button>
              <p v-if="!searching && !matches.length" class="search-status">
                {{ t('frontendSourceNoMatches') }}
              </p>
              <p v-if="partial" class="search-status">
                {{ t('frontendSourceSearchPartial') }}
              </p>
            </template>
            <template v-else>
              <button
                v-for="item in filtered"
                :key="item.path"
                type="button"
                class="source-row"
                :disabled="!!finding && (editor?.isDirty || editor?.busy)"
                :class="{
                  active: activeSource?.path === item.path,
                  diagnostic: Boolean(item.diagnostics?.total),
                  error: Boolean(item.diagnostics?.errors),
                }"
                :title="item.path"
                @click="$emit('open-source', item)"
              >
                <i :class="fileIcon(item.path)"></i>
                <span>
                  <strong>{{ sourceDisplayName(item) }}</strong>
                  <small>{{ shortPath(item.path) }}</small>
                </span>
                <em
                  v-if="item.diagnostics?.total"
                  class="source-diagnostic-badge"
                  :class="{ error: Boolean(item.diagnostics?.errors) }"
                >
                  {{ sourceDiagnosticLabel(item.diagnostics) }}
                </em>
              </button>
              <div v-if="sourceArtifacts.length === 0" class="empty-panel compact">
                <i class="ri-code-s-slash-line"></i>
                <span>{{ t('frontendSourceEmpty') }}</span>
              </div>
              <p v-else-if="!filtered.length" class="search-status">
                {{ t('frontendSourceNoMatches') }}
              </p>
            </template>
          </div>
        </template>
      </aside>
      <FrontendArtifactPreview
        v-if="artifact && inputs"
        :root="inputs.root"
        :path="artifact"
        @close="artifact = ''"
      />
      <FrontendSourceEditor
        v-show="!artifact"
        ref="editor"
        :read-only="pinned || loading"
        :source="activeSource"
        :rtl-sources="rtlSources"
        :review-context="!!finding"
        :focus-target="sourceFocusTarget"
        @navigate="navigate"
        @select-source="$emit('select-source', $event)"
        @saved="sourceSaved"
        @linted="$emit('refresh')"
      />
    </section>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from '@/i18n'
import { useFrontendSourceSearch } from '../frontendSourceSearch'
import { computed, nextTick, ref, watch } from 'vue'
import { getDesktopApi } from '@/platform/desktop'
import type { FrontendInputs, FrontendInput } from '@ecos-studio/shared'
import FrontendArtifactPreview from './FrontendArtifactPreview.vue'
import FrontendFileTabs from './FrontendFileTabs.vue'
import FrontendSourceManager from './FrontendSourceManager.vue'
import FrontendInputTree from './FrontendInputTree.vue'
import FrontendReviewFinding from './FrontendReviewFinding.vue'
import type { ReviewFinding } from './reviewDiagnostics'
import FrontendSourceEditor from '@/components/FrontendSourceEditor.vue'
import { isRtlSource, type RtlSources } from '../rtlLanguage/rtlService'
import type { RtlLocation } from '../rtlLanguage/rtlTypes'

interface PathItem {
  label: string
  path: string
}

interface DiagnosticCount {
  errors: number
  warnings: number
  total: number
}

interface SourcePathItem extends PathItem {
  diagnostics?: DiagnosticCount
}

interface FrontendSourceSelection {
  label: string
  path: string
}

const editor = ref<InstanceType<typeof FrontendSourceEditor>>()
const props = defineProps<{
  finding?: ReviewFinding | null
  activeSource: FrontendSourceSelection | null
  sourceArtifacts: PathItem[]
  sourceFocusTarget: {
    path?: string
    line?: number
    column?: number
    token: number
  } | null
  sourceItems: SourcePathItem[]
  projectPath?: string
  genericRtl?: boolean
  inputsBlocked?: boolean
  fileIcon: (path: string) => string
  shortPath: (path: string) => string
  sourceDiagnosticLabel: (count: DiagnosticCount) => string
  sourceDisplayName: (item: PathItem) => string
}>()

const emit = defineEmits<{
  (
    event: 'open-source',
    item: PathItem,
    position?: { line: number; column: number },
  ): void
  (event: 'select-source', item: PathItem | null): void
  (event: 'back-to-review'): void
  (event: 'refresh'): void
}>()
const inputs = ref<FrontendInputs>()
// Older reports can reference the working tree even in a pinned workspace.
// Use only the current input manifest for generic RTL.
const rtlSources = computed<RtlSources>((previous) => {
  const manifest = inputs.value
  const files = props.genericRtl
    ? (manifest?.files.filter((file) =>
        ['source', 'header', 'testbench'].includes(file.role),
      ) ?? [])
    : props.sourceItems
  const paths = files.map((file) => file.path).filter(isRtlSource)
  const defines = manifest?.defines ?? []
  // A diagnostics refresh can recreate the list without changing any sources.
  if (
    previous &&
    previous.paths.length === paths.length &&
    paths.every((path, i) => previous.paths[i] === path) &&
    previous.defines.length === defines.length &&
    defines.every((name, i) => previous.defines[i] === name)
  )
    return previous
  return { paths, defines: [...defines] }
})
function navigate({ path, line, column }: RtlLocation) {
  artifact.value = ''
  emit(
    'open-source',
    { path, label: path.split(/[\\/]/).pop() || path },
    { line, column },
  )
}
const manager = ref<InstanceType<typeof FrontendSourceManager>>()
const view = ref<'files' | 'inputs' | 'sources'>('files')
const pinned = computed(
  () =>
    !!inputs.value?.project?.workspaces.find(
      (workspace) => workspace.root === inputs.value?.root,
    )?.revision,
)
const artifact = ref('')
watch([view, () => props.finding, () => props.activeSource?.path], () => {
  artifact.value = ''
})
function sourceSaved() {
  void manager.value?.refreshProject()
  emit('refresh')
}
function openInput(file: FrontendInput) {
  artifact.value = ''
  emit('open-source', { path: file.path, label: file.path.split('/').pop() || file.path })
}
async function saved(report: FrontendInputs) {
  inputs.value = report
  emit('refresh')
  await nextTick()
  void manager.value?.refreshProject()
}
const loading = ref(false)
const error = ref('')
async function loadInputs() {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    const data = await getDesktopApi().workspace.frontendInputs()
    if (!data || data.root !== props.projectPath)
      throw new Error(
        'Project inputs unavailable. Check your ECC-FE runtime and workspace.',
      )
    inputs.value = data
    if (!data.selection?.revision && !data.project) view.value = 'inputs'
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}
watch(
  () => props.genericRtl,
  (show) => {
    if (show && !inputs.value) void loadInputs()
  },
  { immediate: true },
)
const { t } = useI18n()
const { query, searchContents, searching, partial, matches, filtered, term } =
  useFrontendSourceSearch(
    () => props.sourceItems,
    () => props.projectPath,
  )
</script>

<style scoped>
.src-workspace-clean {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  gap: 0;
  padding: 0;
  color: var(--text-primary);
  background: var(--bg-primary);
}

.source-layout {
  display: grid;
  grid-template-columns: clamp(280px, 25%, 350px) minmax(0, 1fr);
  min-width: 0;
  min-height: 0;
}

.source-layout-clean {
  gap: 0;
  width: 100%;
  height: 100%;
}

.source-list {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  border-right: 1px solid var(--border-color);
  background: var(--bg-primary);
}

.source-search {
  display: grid;
  gap: 0.25rem;
  padding: 0.5rem;
  border-bottom: 1px solid var(--border-color);
  font-size: 0.75rem;
}

.source-search input[type='search'] {
  min-width: 0;
  padding: 0.25rem 0.4rem;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-secondary);
}

.search-status {
  padding: 0.5rem;
  color: var(--text-secondary);
  font-size: 0.75rem;
}

.review-context {
  padding: 0 14px 16px;
  max-height: 75%;
  overflow: auto;
  border-bottom: 1px solid var(--border-color);
}
.review-context button {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 12px 0;
  position: sticky;
  top: 0;
  width: 100%;
  background: var(--bg-primary);
  border: 0;
  color: var(--accent-color);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.review-context button:disabled {
  opacity: 0.6;
  cursor: default;
}
.review-context small {
  color: var(--text-secondary);
  font-size: 11px;
  overflow-wrap: anywhere;
}
.review-context > small {
  display: block;
  color: var(--warn-color);
  margin-bottom: 10px;
}
.source-list-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  overflow: auto;
}

.source-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 7px 9px;
  border: 0;
  border-left: 2px solid transparent;
  border-radius: 0;
  background: transparent;
  color: var(--text-primary);
  cursor: pointer;
  text-align: left;
}

.source-row:disabled {
  cursor: default;
  opacity: 0.65;
}

.source-row:not(:disabled):hover,
.source-row.active {
  background: var(--accent-soft);
}

.source-row.diagnostic {
  border-left-color: var(--warn-color);
}

.source-row.diagnostic.error {
  border-left-color: var(--danger-color);
}

.source-row span {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.source-row > i {
  flex-shrink: 0;
  color: var(--text-secondary);
}

.source-row.active > i,
.source-row:hover > i {
  color: var(--accent-color);
}

.source-row strong,
.source-row small {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.source-row strong {
  font-size: 11px;
}

.source-row small {
  color: var(--text-secondary);
  font-family: 'JetBrains Mono', 'SF Mono', ui-monospace, monospace;
  font-size: 10px;
}

.source-diagnostic-badge {
  flex-shrink: 0;
  min-width: 28px;
  padding: 2px 6px;
  border-radius: 999px;
  background: var(--warn-bg);
  color: var(--warn-color);
  font-size: 10px;
  font-style: normal;
  font-weight: 800;
  text-align: center;
}

.source-diagnostic-badge.error {
  background: var(--danger-bg);
  color: var(--danger-color);
}

.empty-panel {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 120px;
  padding: 20px;
  color: var(--text-secondary);
}

.empty-panel.compact {
  min-height: 80px;
  font-size: 11px;
}

@media (max-width: 1180px) {
  .source-layout {
    grid-template-columns: minmax(8rem, 27%) minmax(0, 1fr);
  }
}
</style>
