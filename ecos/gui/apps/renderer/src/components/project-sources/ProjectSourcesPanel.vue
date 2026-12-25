<script setup lang="ts">
import { ui as literal } from '@/i18n/messages'

import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type {
  ProjectSourceFileContent,
  ProjectSourceFileEntry,
  ProjectSourceSearchHit,
} from '@ecos-studio/shared'
import { useConfirmDialog } from '@/composables/useConfirmDialog'
import { useI18n } from '@/i18n'
import { studioSourcesApi } from '@/api/studioSources'
import HdlDiagnosticsPanel from './HdlDiagnosticsPanel.vue'
import ProjectSourceEditor from './ProjectSourceEditor.vue'
import { useProjectSourcesI18n } from './projectSourcesI18n'
import { groupProjectSourceFiles, projectSourceLanguage } from './projectSourcesModel'

const props = defineProps<{
  projectRoot: string
  initialFile?: string
  initialLine?: number
  selectedWorkspacePath?: string
  selectedWorkspaceLabel?: string
  busy?: boolean
  showRtlStudio?: boolean
}>()
const emit = defineEmits<{
  saved: [relativePath: string]
  'open-diff': []
  'open-rtl-studio': []
  'create-verification-branch': []
  'refresh-workspace': []
}>()
const t = useProjectSourcesI18n()
const { t: ui } = useI18n()
const { requestConfirmation } = useConfirmDialog()
const files = ref<ProjectSourceFileEntry[]>([])
const hits = ref<ProjectSourceSearchHit[]>([])
const mode = ref<'files' | 'search'>('files')
const filter = ref('')
const query = ref('')
const listing = ref(false)
const searching = ref(false)
const opening = ref(false)
const saving = ref(false)
const fileLimit = ref(false)
const searchLimit = ref(false)
const listError = ref('')
const searchError = ref('')
const editorError = ref('')
const active = ref<ProjectSourceFileContent>()
const draft = ref('')
const location = ref<{ line: number; column?: number }>()
const sourceSaveRevision = ref(0)
let editorRequest = 0
let saveRequest = 0

const groups = computed(() => groupProjectSourceFiles(files.value, filter.value))
const hasFiles = computed(() => Object.values(groups.value).some((files) => files.length))
const language = computed(() => projectSourceLanguage(active.value?.relativePath ?? ''))
const dirty = computed(() => !!active.value && draft.value !== active.value.content)
const actionsDisabled = computed(() => props.busy || opening.value || saving.value)

function detail(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

async function canDiscard() {
  if (!dirty.value) return true
  const request = editorRequest
  const content = draft.value
  const accepted = await requestConfirmation({
    title: ui('discardSourceEdits'),
    message: t('discard'),
    confirmLabel: ui('discardEdits'),
    cancelLabel: ui('cancel'),
    tone: 'warn',
  })
  return accepted && request === editorRequest && draft.value === content
}
defineExpose({ canDiscard, dirty })

function onUnload(event: BeforeUnloadEvent) {
  if (!dirty.value) return
  event.preventDefault()
  event.returnValue = true
}

onMounted(() => window.addEventListener('beforeunload', onUnload))
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onUnload)
  editorRequest++
  saveRequest++
})

watch(
  () => props.projectRoot,
  async (root, _previous, onCleanup) => {
    let current = true
    onCleanup(() => {
      current = false
    })
    listError.value = ''
    fileLimit.value = false
    files.value = []
    active.value = undefined
    draft.value = ''
    location.value = undefined
    editorRequest++
    saveRequest++
    saving.value = false
    opening.value = false
    if (!root) return
    listing.value = true
    try {
      const result = await studioSourcesApi.listFiles(root)
      if (current) {
        files.value = result.files
        fileLimit.value = result.truncated
        if (!props.initialFile && !active.value && !opening.value) {
          const { rtl, constraints, config } = groupProjectSourceFiles(result.files, '')
          const first = rtl[0] ?? constraints[0] ?? config[0] ?? result.files[0]
          if (first) void openFile(first.relativePath)
        }
      }
    } catch (error) {
      if (current) listError.value = detail(error)
    } finally {
      if (current) listing.value = false
    }
  },
  { immediate: true },
)

watch(
  [() => props.projectRoot, () => props.initialFile, () => props.initialLine],
  ([_root, path, line]) => {
    if (path) void openFile(path, line ? { line } : undefined)
  },
  { immediate: true },
)

watch(
  [() => props.projectRoot, mode, query],
  ([root, selectedMode, text], _previous, onCleanup) => {
    hits.value = []
    searchLimit.value = false
    searchError.value = ''
    searching.value = selectedMode === 'search' && Boolean(root && text.trim())
    if (!searching.value) return
    let current = true
    const timer = window.setTimeout(async () => {
      try {
        const result = await studioSourcesApi.searchFiles(root, text)
        if (current) {
          hits.value = result.hits
          searchLimit.value = result.truncated
        }
      } catch (error) {
        if (current) searchError.value = detail(error)
      } finally {
        if (current) searching.value = false
      }
    }, 220)
    onCleanup(() => {
      current = false
      window.clearTimeout(timer)
    })
  },
)

async function openFile(path: string, target?: typeof location.value, reload = false) {
  if (!props.projectRoot || saving.value) return
  if (!reload && active.value?.relativePath === path && !opening.value) {
    location.value = target
    return
  }
  if (dirty.value && !(await canDiscard())) return
  const request = ++editorRequest
  opening.value = true
  editorError.value = ''
  try {
    const file = await studioSourcesApi.readFile(props.projectRoot, path)
    if (request !== editorRequest) return
    active.value = file
    draft.value = file.content
    location.value = target
  } catch (error) {
    if (request === editorRequest) editorError.value = detail(error)
  } finally {
    if (request === editorRequest) opening.value = false
  }
}

async function save() {
  const file = active.value
  if (!file || file.readonly || !dirty.value || actionsDisabled.value) return
  const request = ++saveRequest
  const root = props.projectRoot
  const content = draft.value
  saving.value = true
  editorError.value = ''
  try {
    const result = await studioSourcesApi.writeFile(root, file.relativePath, content)
    if (request !== saveRequest) return
    active.value = { ...file, ...result, content }
    sourceSaveRevision.value++
    emit('saved', result.relativePath)
  } catch (error) {
    if (request === saveRequest) editorError.value = detail(error)
  } finally {
    if (request === saveRequest) saving.value = false
  }
}
</script>

<template>
  <section class="source-studio hub-card" :aria-label="t('title')">
    <aside class="source-sidebar">
      <div class="source-modes" role="group" :aria-label="t('title')">
        <button type="button" :aria-pressed="mode === 'files'" @click="mode = 'files'">
          {{ t('files') }}
        </button>
        <button type="button" :aria-pressed="mode === 'search'" @click="mode = 'search'">
          {{ t('search') }}
        </button>
      </div>
      <input
        v-if="mode === 'files'"
        v-model="filter"
        type="search"
        :aria-label="t('filter')"
        :placeholder="t('filter')"
      />
      <input
        v-else
        v-model="query"
        type="search"
        maxlength="512"
        :aria-label="t('query')"
        :placeholder="t('query')"
      />
      <div v-if="mode === 'files'" class="source-scroll">
        <p v-if="listing || listError || !hasFiles" class="source-status" role="status">
          {{ listError || t(listing ? 'loadingFiles' : 'noFiles') }}
        </p>
        <template v-for="(group, category) in groups" :key="category">
          <section v-if="group.length" class="source-group">
            <h3>{{ t(category) }}</h3>
            <button
              v-for="file in group"
              :key="file.relativePath"
              type="button"
              class="source-item"
              :aria-pressed="active?.relativePath === file.relativePath"
              :title="file.relativePath"
              @click="openFile(file.relativePath)"
            >
              <span class="source-type font-mono-tech">{{
                file.name.includes('.')
                  ? file.name.slice(file.name.lastIndexOf('.') + 1).toUpperCase()
                  : '—'
              }}</span>
              <span data-user-content class="source-path font-mono-tech">{{
                file.relativePath
              }}</span>
            </button>
          </section>
        </template>
        <p v-if="fileLimit" class="source-status">{{ t('partial') }}</p>
      </div>
      <div v-else class="source-scroll">
        <p
          v-if="searchError || searching || (query.trim() && !hits.length)"
          class="source-status"
          role="status"
        >
          {{ searchError || t(searching ? 'searching' : 'noMatches') }}
        </p>
        <button
          v-for="hit in hits"
          :key="hit.relativePath + ':' + hit.line + ':' + hit.column"
          type="button"
          class="source-hit font-mono-tech"
          :title="hit.relativePath + ':' + hit.line"
          @click="openFile(hit.relativePath, { line: hit.line, column: hit.column })"
        >
          <strong class="source-path">{{ hit.relativePath }}:{{ hit.line }}</strong>
          <span class="source-path">{{ hit.preview }}</span>
        </button>
        <p v-if="searchLimit" class="source-status">{{ t('partial') }}</p>
      </div>
    </aside>
    <div class="source-main">
      <header class="source-toolbar">
        <div v-if="active" class="source-identity">
          <strong
            data-user-content
            class="source-path font-mono-tech"
            :title="active.relativePath"
            >{{ active.relativePath }}</strong
          >
          <span class="source-type font-mono-tech">{{ language }}</span>
          <span v-if="dirty" class="source-modified">{{ t('modified') }}</span>
          <span v-if="active.readonly" class="source-type">{{ t('readOnly') }}</span>
        </div>
        <div class="source-actions">
          <button
            v-if="showRtlStudio"
            type="button"
            :disabled="actionsDisabled"
            @click="emit('open-rtl-studio')"
          >
            {{ literal('RTL Studio 生成源码') }}
          </button>
          <button
            v-if="active"
            type="button"
            class="source-save"
            :disabled="!dirty || active.readonly || actionsDisabled"
            aria-keyshortcuts="Control+S Meta+S"
            @click="save"
          >
            {{ t('save') }}
          </button>
          <button
            v-if="active"
            type="button"
            :disabled="actionsDisabled"
            @click="openFile(active.relativePath, location, true)"
          >
            {{ t('reload') }}
          </button>
        </div>
      </header>
      <HdlDiagnosticsPanel
        :project-root="projectRoot"
        :files="files"
        :listing="listing"
        :partial-listing="fileLimit || Boolean(listError)"
        :save-revision="sourceSaveRevision"
        @jump="(file, line) => openFile(file, { line })"
      />
      <p v-if="opening || editorError || !active" class="source-status" role="status">
        {{ editorError || t(opening ? 'loadingFile' : 'selectFile') }}
      </p>
      <ProjectSourceEditor
        v-if="active"
        :key="active.relativePath"
        :content="draft"
        :path="active.relativePath"
        :language="language"
        :readonly="active.readonly || actionsDisabled"
        :location="location"
        @edit="draft = $event"
        @save="save"
      />
    </div>
  </section>
</template>

<style scoped>
.source-studio {
  grid-template-columns: 260px minmax(0, 1fr);
  min-height: min(38rem, 75vh);
  gap: 0;
  overflow: hidden;
  padding: 0;
}

.source-sidebar,
.source-main {
  display: flex;
  min-width: 0;
  flex-direction: column;
}

.source-sidebar {
  gap: 0.6rem;
  max-height: max(34rem, 75vh);
  padding: 0.75rem;
  border-right: 1px solid var(--border-subtle);
}

.source-scroll {
  overflow: auto;
  min-height: 0;
}

.source-modes,
.source-toolbar,
.source-identity,
.source-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.45rem;
}

.source-toolbar {
  min-height: 3.1rem;
  justify-content: space-between;
  padding: 0.5rem 0.75rem;
  border-bottom: 1px solid var(--border-subtle);
}

.source-identity {
  min-width: 0;
}

.source-toolbar .source-save:not(:disabled) {
  color: var(--accent-color);
  border-color: var(--accent-color);
}

.source-group h3 {
  margin: 0.65rem 0.2rem 0.3rem;
  font-size: 0.75rem;
  color: var(--text-secondary);
}

.source-sidebar :is(.source-item, .source-hit) {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  width: 100%;
  text-align: left;
  border-color: transparent;
  background: transparent;
}

.source-sidebar .source-hit {
  display: grid;
  gap: 0.15rem;
  margin-bottom: 0.25rem;
}

.source-hit > span,
.source-status {
  color: var(--text-secondary);
}

.source-status {
  margin: 0.65rem;
  font-size: 0.8rem;
}

.source-path {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.source-type {
  flex: none;
  padding: 0.1rem 0.35rem;
  border: 1px solid var(--border-subtle);
  border-radius: 0.3rem;
  color: var(--text-secondary);
  font-size: 0.72rem;
}

.source-modified {
  color: var(--warning-color);
  font-size: 0.75rem;
}

@media (max-width: 800px) {
  .source-studio {
    grid-template-columns: minmax(0, 1fr);
  }

  .source-sidebar {
    max-height: 15rem;
    border-right: 0;
    border-bottom: 1px solid var(--border-subtle);
  }
}
</style>
