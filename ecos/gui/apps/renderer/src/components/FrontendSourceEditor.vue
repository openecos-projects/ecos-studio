<template>
  <div class="source-editor">
    <FrontendSourceTabStrip
      v-if="tabs.length"
      :tabs="tabs"
      :active-path="activeSource?.path"
      :is-dirty="sourceTabs.isDirty"
      :busy="saving"
      @select="selectSourceTab"
      @close="closeSourceTab"
    />
    <div v-if="!activeSource?.path" class="source-empty">
      <i class="ri-file-code-line"></i>
      <span>{{ ui('Select a source file from Src.') }}</span>
    </div>

    <template v-else>
      <header class="source-toolbar">
        <div v-if="rtlActive" class="source-actions">
          <button
            type="button"
            class="icon-action"
            :disabled="!history.canBack || busy"
            :aria-label="t('frontendRtlGoBack')"
            :title="t('frontendRtlGoBack') + ' (Alt+←)'"
            @click="rtl.move(-1)"
          >
            <i class="ri-arrow-left-line" aria-hidden="true"></i>
          </button>
          <button
            type="button"
            class="icon-action"
            :disabled="!history.canForward || busy"
            :aria-label="t('frontendRtlGoForward')"
            :title="t('frontendRtlGoForward') + ' (Alt+→)'"
            @click="rtl.move(1)"
          >
            <i class="ri-arrow-right-line" aria-hidden="true"></i>
          </button>
        </div>
        <div class="source-title">
          <strong :title="activeSource.path">{{
            activeSource.label || fileName(activeSource.path)
          }}</strong>
          <span data-user-content :title="activeSource.path">{{
            activeSource.path
          }}</span>
        </div>
        <div class="source-actions">
          <button
            v-if="rtlActive && issues.length"
            type="button"
            class="live-summary"
            :title="liveTitle"
            :aria-label="liveTitle"
            @click="nextIssue"
          >
            <span v-if="warningCount"
              ><i class="ri-alert-line" aria-hidden="true"></i>{{ warningCount }}</span
            >
            <span v-if="noteCount" class="live-info"
              ><i class="ri-information-line" aria-hidden="true"></i>{{ noteCount }}</span
            >
          </button>
          <span
            v-if="rtlActive"
            class="source-state"
            :title="partial ? t('frontendRtlPartial') : t('frontendRtlNavigate')"
          >
            <i
              :class="partial ? 'ri-alert-line' : 'ri-code-s-slash-line'"
              aria-hidden="true"
            ></i>
            {{ indexing ? t('frontendRtlLoading') : 'RTL' }}
          </span>
          <span class="source-state" :class="{ dirty: isDirty, saving }">{{
            sourceStateText
          }}</span>
          <button
            type="button"
            class="icon-action"
            :title="ui('Reload')"
            :disabled="busy"
            @click="reloadSource"
          >
            <i :class="loading ? 'ri-loader-4-line spin' : 'ri-refresh-line'"></i>
          </button>
          <button
            type="button"
            class="icon-action"
            :title="ui('Save')"
            :disabled="!canSave"
            @click="void saveSource()"
          >
            <i :class="saving ? 'ri-loader-4-line spin' : 'ri-save-3-line'"></i>
          </button>
          <button
            type="button"
            class="text-action"
            :disabled="!canLint"
            @click="void runLint()"
          >
            <i
              :class="lintRunning ? 'ri-loader-4-line spin' : 'ri-shield-check-line'"
            ></i>
            <span>{{ ui('Lint') }}</span>
          </button>
        </div>
      </header>

      <div v-if="error" class="source-error">
        <i class="ri-error-warning-line"></i>
        <details v-if="externalAccessDenied">
          <summary>
            External source unavailable. Reopen the workspace and choose Allow Access only
            if you trust the listed paths.
          </summary>
          {{ error }}
        </details>
        <span v-else>{{ error }}</span>
      </div>

      <div
        class="editor-wrap monaco-widget-overflow-host"
        :class="`theme-${editorTheme}`"
      >
        <div ref="editorHost" class="editor-host monaco-widget-overflow-host"></div>
        <p v-if="notice" role="status" class="source-notice">{{ notice }}</p>
        <RtlPeek
          v-if="peek"
          v-bind="peek"
          @navigate="rtl.navigate"
          @close="rtl.closePeek"
        />
        <div v-if="loading" class="editor-overlay">
          <i class="ri-loader-4-line spin"></i>
          <span>{{ ui('Loading') }}</span>
        </div>
      </div>

      <section class="lint-panel">
        <div class="lint-head">
          <div>
            <strong :class="lintStatus">{{ lintTitle }}</strong>
            <span>{{ lintSubtitle }}</span>
          </div>
          <button
            type="button"
            class="icon-action compact"
            :disabled="!diagnostics.length && !lintLog"
            :title="showLintLog ? ui('Hide log') : ui('Show log')"
            @click="showLintLog = !showLintLog"
          >
            <i :class="showLintLog ? 'ri-list-check' : 'ri-terminal-box-line'"></i>
          </button>
        </div>

        <div v-if="diagnostics.length" class="diagnostics">
          <button
            v-for="diagnostic in diagnostics"
            :key="diagnosticKey(diagnostic)"
            type="button"
            class="diagnostic-row"
            :class="diagnostic.severity"
            @click="jumpToDiagnostic(diagnostic)"
          >
            <i
              :class="
                diagnostic.severity === 'error' ? 'ri-close-circle-line' : 'ri-alert-line'
              "
            ></i>
            <span>
              <strong>{{ diagnostic.code }}</strong>
              <small>{{ diagnosticLocation(diagnostic) }}</small>
              <em>{{ diagnostic.message || diagnostic.raw }}</em>
            </span>
          </button>
        </div>

        <pre v-if="showLintLog && lintLog" class="lint-log">{{ lintLog }}</pre>
      </section>
    </template>
  </div>
</template>

<script setup lang="ts">
import { ui } from '@/i18n/messages'

import FrontendSourceTabStrip from './frontend/FrontendSourceTabStrip.vue'
import {
  beginFileSave,
  finishFileSave,
  frontendSourceDraftScope,
  frontendSourceDraftSession,
  markFileSaved,
} from './frontendSourceDraftStore'
import type { FrontendSourceTab } from './frontendSourceTabs'
import { useConfirmDialog } from '@/composables/useConfirmDialog'
import { useI18n } from '@/i18n'
import type * as Monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { CMDEnum, InfoEnum, ResponseEnum, StateEnum } from '@/api/type'
import { getInfoApi, runStepApi } from '@/api/flow'
import { useWorkspace } from '@/composables/useWorkspace'
import {
  captureResourceStalenessContext,
  confirmStaleResourceRerun,
} from '@/composables/useResourceStalenessGuard'
import { useThemeStore } from '@/stores/themeStore'
import { frontendSourceLanguageForPath } from './frontendSourceLanguage'
import RtlPeek from './rtlLanguage/RtlPeek.vue'
import { useRtlNavigation } from './rtlLanguage/useRtlNavigation'
import { isRtlWarning } from './rtlLanguage/rtlLiveDiagnostics'
import { isRtlSource, SOURCE_CHAR_LIMIT, type RtlSources } from './rtlLanguage/rtlService'
import type { RtlLocation } from './rtlLanguage/rtlTypes'
import {
  readOptionalProjectTextFileTail,
  writeProjectTextFile,
} from '@/utils/projectFiles'
import {
  countVerilatorDiagnostics,
  diagnosticMatchesPath,
  fileName,
  parseVerilatorDiagnostics,
  type VerilatorDiagnostic,
} from '@/utils/verilatorDiagnostics'

interface FrontendSourceSelection {
  label: string
  path: string
}

interface PathItem {
  label: string
  path: string
}

interface FrontendStepDetail {
  state?: string
  logs?: PathItem[]
  reports?: PathItem[]
}

const props = defineProps<{
  readOnly?: boolean
  rtlSources?: RtlSources
  reviewContext?: boolean
  source: FrontendSourceSelection | null
  focusTarget?: {
    path?: string
    line?: number
    column?: number
    token?: number
  } | null
}>()

const emit = defineEmits<{
  saved: []
  linted: []
  selectSource: [source: FrontendSourceTab | null]
  navigate: [target: RtlLocation]
}>()

const LINT_LOG_CHAR_LIMIT = 300_000
// Monaco 0.55 queues word highlighting for 50 ms after focus and cursor
// changes. Replacing its model during that interval rejects the pending task.
const WORD_HIGHLIGHT_DELAY = 50
const DIAGNOSTIC_MARKER_OWNER = 'ecos-verilator-lint'

const { currentProject, showToast, invalidateWorkspaceResources, workspaceSession } =
  useWorkspace()
const themeStore = useThemeStore()
const editorHost = ref<HTMLElement | null>(null)
const loading = ref(false)
const localSaveInFlight = ref(false)
const error = ref('')
const externalAccessDenied = ref(false)
const { t } = useI18n()
const { requestConfirmation } = useConfirmDialog()
const draftScope = frontendSourceDraftScope(
  currentProject.value?.path,
  workspaceSession.value.sessionId,
)
const { sourceTabs, drafts } = frontendSourceDraftSession(draftScope)
const { tabs, activeTab: activeSource } = sourceTabs
const activeDraft = computed(() => drafts.get(activeSource.value?.path ?? ''))
const savedContent = computed(() => activeDraft.value?.savedContent)
const isDirty = computed(() => activeDraft.value?.dirty ?? false)
const lintRunning = ref(false)
const lintStatus = ref<'idle' | 'running' | 'success' | 'failed' | 'error'>('idle')
const lintLog = ref('')
const showLintLog = ref(false)
const diagnostics = ref<VerilatorDiagnostic[]>([])
const sourceTruncated = ref(false)

let monaco: typeof Monaco | null = null
let editor: Monaco.editor.IStandaloneCodeEditor | null = null
let sourceModel: Monaco.editor.ITextModel | null = null
let modelChangeSubscription: Monaco.IDisposable | null = null
let applyTheme: ((theme: 'light' | 'dark') => void) | null = null
let initializePromise: Promise<void> | null = null
let editorId = 0
let activeModelPath = ''
let loadToken = 0
let applyingContent = false
let componentDisposed = false

const editorTheme = computed<'dark' | 'light'>(() =>
  themeStore.themeName === 'dark' ? 'dark' : 'light',
)
const saving = computed(
  () => localSaveInFlight.value || activeDraft.value?.saveToken !== undefined,
)
const busy = computed(() => loading.value || saving.value || lintRunning.value)
const rtlActive = computed(
  () => !!props.rtlSources && isRtlSource(activeSource.value?.path ?? ''),
)
const rtl = useRtlNavigation({
  root: currentProject.value?.path,
  sources: () => props.rtlSources,
  drafts,
  path: () =>
    rtlActive.value &&
    activeModelPath === activeSource.value?.path &&
    !busy.value &&
    !error.value &&
    !sourceTruncated.value &&
    !(props.reviewContext && isDirty.value) &&
    activeDraft.value
      ? activeModelPath
      : undefined,
  open(target) {
    if (target.path === activeModelPath) jumpToPosition(target.line, target.column)
    else emit('navigate', target)
  },
})
const { history, peek, notice, loading: indexing, partial, issues } = rtl
const warningCount = computed(() => issues.value.filter(isRtlWarning).length)
const noteCount = computed(() => issues.value.length - warningCount.value)
const liveTitle = computed(() =>
  t('frontendRtlLiveNext', {
    warnings: warningCount.value,
    notes: noteCount.value,
  }),
)
function nextIssue() {
  const cursor = editor?.getPosition()
  if (!cursor) return
  const sorted = [...issues.value].sort((a, b) => a.line - b.line || a.column - b.column)
  const target =
    sorted.find(
      (item) =>
        item.line > cursor.lineNumber ||
        (item.line === cursor.lineNumber && item.column > cursor.column),
    ) ?? sorted[0]
  if (target) jumpToPosition(target.line, target.column)
}
defineExpose({ isDirty, busy, reloadSource })
const canSave = computed(() =>
  Boolean(
    !props.readOnly &&
    isDirty.value &&
    !busy.value &&
    !externalAccessDenied.value &&
    !sourceTruncated.value &&
    sourceModel &&
    activeModelPath === activeSource.value?.path,
  ),
)
const canLint = computed(() =>
  Boolean(activeSource.value?.path && !busy.value && !externalAccessDenied.value),
)
const sourceStateText = computed(() => {
  if (saving.value) return 'Saving'
  if (loading.value) return ui('Loading')
  if (externalAccessDenied.value) return ui('Not loaded')
  if (props.readOnly) return ui('Read only')
  return isDirty.value ? 'Unsaved' : 'Saved'
})
const lintCounts = computed(() => countVerilatorDiagnostics(diagnostics.value))
const lintTitle = computed(() => {
  if (lintStatus.value === 'running') return 'Lint running'
  if (lintStatus.value === 'success') return 'Lint passed'
  if (lintStatus.value === 'failed') return 'Lint failed'
  if (lintStatus.value === 'error') return 'Lint error'
  return 'Verilator lint'
})
const lintSubtitle = computed(() => {
  if (lintRunning.value) return 'waiting for CLI result'
  if (lintCounts.value.errors || lintCounts.value.warnings) {
    return `${lintCounts.value.errors} errors / ${lintCounts.value.warnings} warnings`
  }
  return lintLog.value ? 'no diagnostics parsed' : 'not run yet'
})

watch(
  () => props.source,
  (source, previous) => {
    if (source) sourceTabs.openOrActivate(source)
    else if (previous) sourceTabs.deactivate()
  },
  { immediate: true },
)

onMounted(() => void loadSource())

function selectSourceTab(tab: FrontendSourceTab): void {
  sourceTabs.openOrActivate(tab)
  emit('selectSource', tab)
}

async function closeSourceTab(tab: FrontendSourceTab): Promise<void> {
  const discard = sourceTabs.isDirty(tab.path)
  if (discard && !(await confirmDiscard(tab))) return
  if (componentDisposed) return
  const wasActive = activeSource.value?.path === tab.path
  if (!sourceTabs.close(tab.path, discard)) return
  const draft = drafts.get(tab.path)
  if (draft?.saveToken !== undefined) {
    // Discard edits while still letting the outstanding write settle.
    draft.content = draft.saveToken.content
    draft.dirty = draft.content !== draft.savedContent
  } else drafts.delete(tab.path)
  if (wasActive) emit('selectSource', activeSource.value)
}

function confirmDiscard(tab: FrontendSourceTab): Promise<boolean> {
  return requestConfirmation({
    title: t('discardSourceEdits'),
    message: t('frontendSourceDiscard', { name: tab.label }),
    confirmLabel: t('discardEdits'),
    cancelLabel: t('cancel'),
    tone: 'warn',
  })
}

async function reloadSource(): Promise<void> {
  const tab = activeSource.value
  if (!tab || (sourceTabs.isDirty(tab.path) && !(await confirmDiscard(tab)))) return
  if (activeSource.value?.path === tab.path && !componentDisposed)
    await loadSource({ reload: true })
}

onBeforeUnmount(() => {
  componentDisposed = true
  loadToken += 1
  disposeEditor()
  monaco = null
  applyTheme = null
})

watch(
  () => activeSource.value?.path,
  () => {
    resetLint()
    void loadSource()
  },
  { flush: 'post' },
)

watch(
  () => props.focusTarget?.token,
  () => {
    focusExternalTarget()
  },
)

watch(
  () => props.readOnly,
  (readOnly) => {
    editor?.updateOptions({
      readOnly:
        !!readOnly ||
        loading.value ||
        sourceTruncated.value ||
        externalAccessDenied.value,
    })
  },
)

watch(editorTheme, (theme) => {
  applyTheme?.(theme)
})

async function ensureEditor(): Promise<void> {
  if (editor || componentDisposed || !activeSource.value?.path) return
  if (initializePromise) {
    await initializePromise
    return
  }

  initializePromise = initializeEditor()
  try {
    await initializePromise
  } finally {
    initializePromise = null
  }
}

async function initializeEditor(): Promise<void> {
  const runtime = await import('./monacoRuntime')
  if (componentDisposed || !activeSource.value?.path || !editorHost.value) return

  editorId ||= runtime.nextMonacoEditorId()
  monaco = runtime.getMonacoRuntime(editorTheme.value)
  applyTheme = runtime.setMonacoTheme
  editor = monaco.editor.create(editorHost.value, {
    model: null,
    readOnly: true,
    domReadOnly: false,
    ariaLabel: 'Source code editor',
    automaticLayout: true,
    wordWrap: 'on',
    wrappingIndent: 'same',
    lineNumbers: 'on',
    glyphMargin: true,
    folding: true,
    minimap: { enabled: false },
    renderLineHighlight: 'all',
    scrollBeyondLastLine: false,
    smoothScrolling: true,
    contextmenu: true,
    links: true,
    stickyScroll: { enabled: false },
    fontFamily:
      "'JetBrains Mono', 'Cascadia Code', 'SFMono-Regular', Consolas, 'Liberation Mono', monospace",
    fontSize: 14,
    lineHeight: 22,
    padding: { top: 14, bottom: 18 },
    scrollbar: {
      verticalScrollbarSize: 8,
      horizontalScrollbarSize: 8,
      alwaysConsumeMouseWheel: false,
    },
  })
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void saveSource())
  rtl.attach(monaco, editor)
}

async function loadSource({ reload = false } = {}): Promise<void> {
  peek.value = undefined
  notice.value = ''
  if (reload) rtl.invalidate()
  const token = ++loadToken
  const source = activeSource.value
  if (!source?.path) {
    loading.value = false
    disposeEditor()
    sourceTruncated.value = false
    return
  }

  loading.value = true
  externalAccessDenied.value = false
  error.value = ''
  editor?.updateOptions({ readOnly: true })
  try {
    await ensureEditor()
    if (token !== loadToken || !editor || !monaco) return
    const targetModel = activateSourceModel(source.path)
    const draft = drafts.get(source.path)
    sourceTruncated.value = false
    if (draft && (draft.saveToken !== undefined || (!reload && draft.dirty))) {
      if (reload && draft.saveToken) draft.content = draft.saveToken.content
      setEditorContent(draft.content)
      updateDirtyState(source.path, targetModel.getValue())
    } else {
      const result = await readOptionalProjectTextFileTail(
        source.path,
        SOURCE_CHAR_LIMIT,
        {
          projectPath: currentProject.value?.path,
        },
      )
      if (token !== loadToken || targetModel !== sourceModel) return
      if (!result) {
        throw new Error('Source file is not readable in current workspace scope.')
      }
      sourceTruncated.value = result.truncated
      setEditorContent(
        result.truncated
          ? `/* File is too large; showing tail only. */\n${result.content}`
          : result.content,
      )
      const content = targetModel.getValue()
      if (result.truncated) drafts.delete(source.path)
      else drafts.set(source.path, { content, savedContent: content, dirty: false })
      sourceTabs.setDirty(source.path, false)
    }
    updateDiagnosticMarkers()
    focusExternalTarget()
  } catch (err) {
    if (token === loadToken) {
      error.value = err instanceof Error ? err.message : String(err)
      externalAccessDenied.value = error.value.includes(
        'Refusing to grant access outside current project',
      )
    }
  } finally {
    if (token === loadToken) {
      loading.value = false
      editor?.updateOptions({
        readOnly: !!props.readOnly || sourceTruncated.value || externalAccessDenied.value,
      })
    }
  }
}

async function saveSource(): Promise<void> {
  const sourcePath = activeSource.value?.path
  const targetModel = sourceModel
  if (
    props.readOnly ||
    externalAccessDenied.value ||
    !sourcePath ||
    !targetModel ||
    activeModelPath !== sourcePath
  )
    return
  if (sourceTruncated.value) {
    error.value =
      'This source file is displayed as a truncated tail and cannot be saved safely.'
    showToast({
      severity: 'warn',
      summary: ui('Save Blocked'),
      detail: error.value,
      life: 5000,
    })
    return
  }
  if (!isDirty.value || busy.value) return

  const saveToken = beginFileSave(draftScope, sourcePath)
  if (saveToken === undefined) return
  localSaveInFlight.value = true
  error.value = ''
  const content = targetModel.getValue()
  const projectPath = currentProject.value?.path
  try {
    await writeProjectTextFile(sourcePath, content, { projectPath })
    markFileSaved(draftScope, sourcePath, content, saveToken)
    rtl.invalidate()
    emit('saved')
    showToast({
      severity: 'success',
      summary: ui('Source Saved'),
      detail: fileName(sourcePath),
      life: 3000,
    })
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
    showToast({
      severity: 'error',
      summary: ui('Save Failed'),
      detail: error.value,
      life: 6000,
    })
  } finally {
    finishFileSave(draftScope, sourcePath, saveToken)
    localSaveInFlight.value = false
  }
}

async function runLint(allowStaleResources = false): Promise<void> {
  const isCurrentContext = captureResourceStalenessContext()
  const directory = currentProject.value?.path
  if (!directory) return
  const previousLint = {
    sourcePath: activeSource.value?.path,
    status: lintStatus.value,
    log: lintLog.value,
    diagnostics: diagnostics.value,
  }
  lintRunning.value = true
  lintStatus.value = 'running'
  lintLog.value = ''
  setDiagnostics([])
  try {
    const result = await runStepApi({
      cmd: CMDEnum.run_step,
      data: {
        designTool: 'frontend',
        directory,
        workspaceHandle: workspaceSession.value.workspaceId,
        step: 'lint',
        rerun: true,
        ...(allowStaleResources ? { allowStaleResources: true } : {}),
      },
    })
    lintStatus.value = result.data?.state === StateEnum.Success ? 'success' : 'failed'
    await loadLintDetail()
    invalidateWorkspaceResources(['flow', 'step', 'logs'])
    emit('linted')
  } catch (err) {
    if (
      confirmStaleResourceRerun(
        err,
        'lint step',
        async (allowStale) => {
          await runLint(allowStale)
        },
        isCurrentContext,
      )
    ) {
      if (isCurrentContext() && activeSource.value?.path === previousLint.sourcePath) {
        lintStatus.value = previousLint.status
        lintLog.value = previousLint.log
        setDiagnostics(previousLint.diagnostics)
      }
      return
    }
    lintStatus.value = 'error'
    lintLog.value = err instanceof Error ? err.message : String(err)
  } finally {
    lintRunning.value = false
  }
}

async function loadLintDetail(): Promise<void> {
  const response = await getInfoApi({
    cmd: CMDEnum.get_info,
    data: {
      designTool: 'frontend',
      directory: currentProject.value?.path,
      workspaceHandle: workspaceSession.value.workspaceId,
      step: 'lint',
      id: InfoEnum.frontend_detail,
    },
  })
  if (response.response !== ResponseEnum.success) {
    lintLog.value = response.message?.join('\n') || 'Unable to load lint log.'
    return
  }

  const detail = response.data.info as FrontendStepDetail
  const logs = [...(detail.logs || []), ...(detail.reports || [])]
  const logPath = logs.find(
    (item) => /log/i.test(item.label) || /\.log(\.txt)?$/i.test(item.path),
  )?.path
  if (!logPath) {
    lintLog.value = JSON.stringify(detail, null, 2)
    setDiagnostics(parseCurrentDiagnostics(lintLog.value))
    return
  }

  const log = await readOptionalProjectTextFileTail(logPath, LINT_LOG_CHAR_LIMIT, {
    projectPath: currentProject.value?.path,
  })
  lintLog.value = log?.content || ''
  setDiagnostics(parseCurrentDiagnostics(lintLog.value))
}

function parseCurrentDiagnostics(text: string): VerilatorDiagnostic[] {
  const sourcePath = activeSource.value?.path || ''
  return parseVerilatorDiagnostics(text).filter(
    (diagnostic) => !sourcePath || diagnosticMatchesPath(diagnostic.file, sourcePath),
  )
}

function updateDirtyState(path: string, content: string): void {
  const draft = drafts.get(path)
  if (!draft) return
  draft.content = content
  draft.dirty = content !== draft.savedContent
  sourceTabs.setDirty(path, draft.dirty)
}

watch(savedContent, () => {
  if (sourceModel && !loading.value && activeModelPath === activeSource.value?.path) {
    updateDirtyState(activeModelPath, sourceModel.getValue())
  }
})

function activateSourceModel(sourcePath: string): Monaco.editor.ITextModel {
  if (!monaco || !editor) throw new Error('Monaco source editor is not ready.')
  if (sourceModel && activeModelPath === sourcePath) return sourceModel

  disposeSourceModel()
  const normalizedPath = sourcePath.replace(/\\/g, '/')
  const modelPath = normalizedPath.startsWith('/') ? normalizedPath : `/${normalizedPath}`
  sourceModel = monaco.editor.createModel(
    '',
    frontendSourceLanguageForPath(sourcePath),
    monaco.Uri.from({
      scheme: 'file',
      authority: `ecos-studio-source-${editorId}`,
      path: modelPath,
    }),
  )
  activeModelPath = sourcePath
  sourceTruncated.value = false
  // The RTL binding highlights references by declaration and cancels pending
  // work on model changes. Keep Monaco's word highlighter for other languages.
  editor.updateOptions({
    occurrencesHighlight: rtlActive.value ? 'off' : 'singleFile',
    bracketPairColorization: { enabled: true, independentColorPoolPerBracketType: true },
    guides: {
      bracketPairs: rtlActive.value ? 'active' : false,
      highlightActiveIndentation: true,
    },
  })
  editor.setModel(sourceModel)
  modelChangeSubscription = editor.onDidChangeModelContent(() => {
    if (applyingContent || loading.value) return
    peek.value = undefined
    updateDirtyState(activeModelPath, currentContent())
  })
  return sourceModel
}

function setEditorContent(content: string): void {
  if (!sourceModel) return
  applyingContent = true
  try {
    sourceModel.setValue(content)
  } finally {
    applyingContent = false
  }
}

function currentContent(): string {
  return sourceModel?.getValue() ?? ''
}

function setDiagnostics(nextDiagnostics: VerilatorDiagnostic[]): void {
  diagnostics.value = nextDiagnostics
  updateDiagnosticMarkers()
}

function updateDiagnosticMarkers(): void {
  if (!monaco || !sourceModel) return
  const markers: Monaco.editor.IMarkerData[] = sourceTruncated.value
    ? []
    : diagnostics.value.map((diagnostic) => {
        const lineNumber = clampLineNumber(diagnostic.line)
        const maxColumn = sourceModel?.getLineMaxColumn(lineNumber) || 1
        const startColumn = Math.min(
          maxColumn,
          Math.max(1, Math.trunc(diagnostic.column || 1)),
        )
        return {
          severity:
            diagnostic.severity === 'error'
              ? monaco?.MarkerSeverity.Error || 8
              : monaco?.MarkerSeverity.Warning || 4,
          code: diagnostic.code,
          message: diagnostic.message || diagnostic.raw,
          source: 'Verilator',
          startLineNumber: lineNumber,
          startColumn,
          endLineNumber: lineNumber,
          endColumn: Math.min(maxColumn, startColumn + 1),
        }
      })
  monaco.editor.setModelMarkers(sourceModel, DIAGNOSTIC_MARKER_OWNER, markers)
}

function jumpToDiagnostic(diagnostic: VerilatorDiagnostic): void {
  jumpToPosition(diagnostic.line, diagnostic.column)
}

function focusExternalTarget(): void {
  const target = props.focusTarget
  if (!target?.line || activeModelPath !== activeSource.value?.path) return
  if (
    target.path &&
    activeSource.value?.path &&
    !diagnosticMatchesPath(target.path, activeSource.value.path)
  )
    return
  jumpToPosition(target.line, target.column || 1)
}

function jumpToPosition(lineNumber: number, columnNumber = 1): void {
  if (!editor || !sourceModel) return
  const targetLine = clampLineNumber(lineNumber)
  const position = {
    lineNumber: targetLine,
    column: Math.min(
      sourceModel.getLineMaxColumn(targetLine),
      Math.max(1, Math.trunc(columnNumber || 1)),
    ),
  }
  editor.setPosition(position)
  editor.revealPositionInCenter(position)
  editor.focus()
}

function clampLineNumber(lineNumber: number): number {
  const normalized = Number.isFinite(lineNumber) ? Math.trunc(lineNumber) : 1
  return Math.min(Math.max(1, normalized), sourceModel?.getLineCount() || 1)
}

function diagnosticKey(diagnostic: VerilatorDiagnostic): string {
  return `${diagnostic.severity}:${diagnostic.code}:${diagnostic.file}:${diagnostic.line}:${diagnostic.column}`
}

function diagnosticLocation(diagnostic: VerilatorDiagnostic): string {
  return `${fileName(diagnostic.file)}:${diagnostic.line}:${diagnostic.column}`
}

function resetLint(): void {
  lintStatus.value = 'idle'
  lintLog.value = ''
  showLintLog.value = false
  setDiagnostics([])
}

function releaseSourceBindings() {
  modelChangeSubscription?.dispose()
  modelChangeSubscription = null
  if (monaco && sourceModel) {
    monaco.editor.setModelMarkers(sourceModel, DIAGNOSTIC_MARKER_OWNER, [])
  }
  const model = sourceModel
  sourceModel = null
  activeModelPath = ''
  return model
}

function disposeSourceModel(): void {
  const model = releaseSourceBindings()
  editor?.setModel(null)
  model?.dispose()
}

function disposeEditor(): void {
  rtl.detach()
  const retiringEditor = editor
  const retiringModel = releaseSourceBindings()
  editor = null
  editorId = 0
  if (retiringEditor) {
    setTimeout(() => {
      retiringEditor.dispose()
      retiringModel?.dispose()
    }, WORD_HIGHLIGHT_DELAY)
  }
}
</script>

<style scoped>
.source-editor {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  background: var(--bg-primary);
  color: var(--text-primary);
}

.source-toolbar,
.source-actions,
.lint-head,
.diagnostic-row {
  display: flex;
  align-items: center;
}

.source-toolbar {
  justify-content: space-between;
  gap: 12px;
  padding: 9px 10px;
  border-bottom: 1px solid var(--border-color);
  background: var(--bg-secondary);
}

.source-title {
  min-width: 0;
  flex: 1;
}

.source-notice {
  position: absolute;
  right: 16px;
  bottom: 12px;
  z-index: 5;
  max-width: 85%;
  margin: 0;
  padding: 7px 12px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  font-size: 12px;
  pointer-events: none;
}

.source-title strong,
.source-title span {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.source-title strong {
  font-size: 12px;
}

.source-title span {
  margin-top: 2px;
  color: var(--text-secondary);
  font-family: 'JetBrains Mono', 'SF Mono', ui-monospace, monospace;
  font-size: 10px;
}

.source-actions {
  gap: 6px;
  flex-shrink: 0;
}

.live-summary,
.live-summary span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.live-summary {
  padding: 4px 7px;
  gap: 9px;
  color: var(--warn-color);
  font: 600 12px/1.4 var(--font-mono);
  cursor: pointer;
  border: 0;
  border-radius: 5px;
  background: var(--bg-tertiary);
}
.live-summary:hover {
  background: var(--hover-bg);
}
.live-info {
  color: var(--info-color);
}
.editor-host :deep(.rtl-live-warning),
.editor-host :deep(.rtl-live-info) {
  font-style: italic;
  font-size: 0.92em;
  color: var(--warn-color);
}
.editor-host :deep(.rtl-live-info) {
  color: var(--info-color);
}

.source-state {
  color: var(--text-secondary);
  font-size: 10px;
  font-weight: 700;
}

.source-state.dirty {
  color: var(--warn-color);
}

.source-state.saving {
  color: #60a5fa;
}

.icon-action,
.text-action {
  border: 0;
  color: var(--text-secondary);
  background: transparent;
  cursor: pointer;
}

.icon-action:focus-visible,
.text-action:focus-visible,
.live-summary:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: 1px;
}

.icon-action {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 7px;
}

.icon-action.compact {
  width: 24px;
  height: 24px;
}

.text-action {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 9px;
  border-radius: 7px;
  background: rgba(var(--accent-rgb, 59, 130, 246), 0.1);
  color: var(--accent-color);
  font-size: 11px;
  font-weight: 700;
}

.icon-action:hover,
.text-action:hover {
  background: rgba(var(--accent-rgb, 59, 130, 246), 0.12);
  color: var(--text-primary);
}

button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.source-error summary {
  cursor: pointer;
}
.source-error details {
  user-select: text;
  max-height: 6em;
  overflow: auto;
}
.source-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  color: var(--danger-color);
  overflow-wrap: anywhere;
  background: color-mix(in srgb, var(--danger-color) 8%, transparent);
  font-size: 11px;
}

.editor-wrap {
  position: relative;
  flex: 1;
  min-height: 220px;
  overflow: hidden;
}

.editor-host {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}

:deep(.monaco-editor),
:deep(.monaco-editor .overflow-guard) {
  border-radius: 0;
}

.editor-overlay,
.source-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--text-secondary);
}

.editor-overlay {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.1);
}

.source-empty {
  height: 100%;
  min-height: 220px;
}

.lint-panel {
  flex-shrink: 0;
  max-height: 220px;
  overflow: auto;
  border-top: 1px solid var(--border-color);
  background: var(--bg-secondary);
}

.lint-head {
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
}

.lint-head strong,
.lint-head span {
  display: block;
}

.lint-head strong {
  font-size: 12px;
}

.lint-head strong.success {
  color: #10b981;
}

.lint-head strong.failed,
.lint-head strong.error {
  color: #ef4444;
}

.lint-head strong.running {
  color: #60a5fa;
}

.lint-head span {
  color: var(--text-secondary);
  font-size: 10px;
}

.diagnostics {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 0 8px 8px;
}

.diagnostic-row {
  gap: 8px;
  width: 100%;
  padding: 7px 8px;
  border: 1px solid var(--border-color);
  border-radius: 7px;
  background: var(--bg-primary);
  color: var(--text-primary);
  text-align: left;
}

.diagnostic-row.error {
  border-color: rgba(239, 68, 68, 0.35);
}

.diagnostic-row.warning {
  border-color: rgba(245, 158, 11, 0.35);
}

.diagnostic-row > span {
  min-width: 0;
}

.diagnostic-row strong,
.diagnostic-row small,
.diagnostic-row em {
  display: block;
}

.diagnostic-row small {
  color: var(--text-secondary);
  font-size: 10px;
}

.diagnostic-row em {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  font-style: normal;
}

.lint-log {
  margin: 0 8px 8px;
  max-height: 120px;
  overflow: auto;
  padding: 8px;
  border: 1px solid var(--border-color);
  border-radius: 7px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 10px;
  line-height: 1.5;
}

.spin {
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
