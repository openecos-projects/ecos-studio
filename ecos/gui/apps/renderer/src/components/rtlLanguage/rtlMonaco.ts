import type * as Monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { watch } from 'vue'
import { useI18n } from '@/i18n'
import type { RtlAnswer, RtlEditorBridge, RtlQuery } from './rtlTypes'

const languages = ['verilog', 'systemverilog']
type Position = Monaco.IPosition
type Model = Monaco.editor.ITextModel

// Source comments and identifiers must never become Markdown links or commands.
function plainText(text: string): Monaco.IMarkdownString {
  const ticks = text.match(/`+/g) ?? []
  const fence = '`'.repeat(ticks.reduce((size, run) => Math.max(size, run.length + 1), 3))
  return { value: fence + '\n' + text + '\n' + fence, isTrusted: false }
}

export function attachRtlMonaco(
  monaco: typeof Monaco,
  editor: Monaco.editor.IStandaloneCodeEditor,
  bridge: RtlEditorBridge,
): Monaco.IDisposable {
  const { t, locale } = useI18n()
  const { KeyCode, KeyMod } = monaco
  const kind = monaco.languages.CompletionItemKind
  const kinds = {
    module: kind.Module,
    parameter: kind.Constant,
    port: kind.Field,
    function: kind.Function,
    signal: kind.Variable,
    keyword: kind.Keyword,
  }
  let disposed = false
  let navigation = 0

  // Providers are global to Monaco. Only answer for this editor's current model.
  async function query(
    model: Model,
    position: Position,
    kind: RtlQuery['kind'],
    cancelled: () => boolean,
  ): Promise<RtlAnswer | undefined> {
    if (
      disposed ||
      model !== editor.getModel() ||
      !languages.includes(model.getLanguageId())
    )
      return
    const path = bridge.path()
    if (!path || cancelled()) return
    const version = model.getVersionId()
    const current = () =>
      !disposed &&
      !cancelled() &&
      model === editor.getModel() &&
      !model.isDisposed() &&
      version === model.getVersionId() &&
      path === bridge.path()
    try {
      const answer = await bridge.query({
        kind,
        path,
        line: position.lineNumber,
        column: position.column,
      })
      if (current()) return answer
    } catch (error) {
      if (!current()) return
      console.error('RTL symbol query failed', error)
      bridge.message(t('frontendRtlQueryFailed'))
    }
  }

  const completion = monaco.languages.registerCompletionItemProvider(languages, {
    triggerCharacters: ['.', ':', '`'],
    async provideCompletionItems(model, position, _context, token) {
      const inactive = () =>
        token.isCancellationRequested ||
        editor.getOption(monaco.editor.EditorOption.readOnly)
      const answer = await query(model, position, 'completion', inactive)
      if (!answer?.completions?.length) return
      // Replace the suffix too when completing in the middle of a name (.di|n()).
      const word = model.getWordAtPosition(position)
      const range = new monaco.Range(
        position.lineNumber,
        word?.startColumn ?? position.column,
        position.lineNumber,
        word?.endColumn ?? position.column,
      )
      return {
        suggestions: answer.completions.map((item) => ({
          label: item.label,
          kind: kinds[item.kind],
          detail: item.detail,
          range,
          insertText: item.insertText,
          insertTextRules: item.snippet
            ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
            : undefined,
        })),
      }
    },
  })
  const hover = monaco.languages.registerHoverProvider(languages, {
    async provideHover(model, position, token) {
      const answer = await query(
        model,
        position,
        'hover',
        () => token.isCancellationRequested,
      )
      if (answer?.hover) return { contents: [plainText(answer.hover)] }
    },
  })

  async function lookUp(
    mode: 'definition' | 'references',
    peek: boolean,
    position: Position | null = editor.getPosition(),
  ) {
    const model = editor.getModel()
    if (!model || !position) return
    const request = ++navigation
    const answer = await query(model, position, mode, () => request !== navigation)
    if (!answer) return
    const locations = answer.locations ?? []
    if (!locations.length) {
      bridge.message(
        t(mode === 'definition' ? 'frontendRtlNoDefinition' : 'frontendRtlNoReferences'),
      )
    } else if (!peek && locations.length === 1) bridge.navigate(locations[0])
    else bridge.preview(mode, locations)
  }

  function history(direction: -1 | 1) {
    navigation++
    bridge.history(direction)
  }

  // Monaco captures menu labels when the action is added.
  const stop = watch(
    locale,
    (_, __, cleanup) => {
      const action = (
        id: string,
        label: string,
        key: number,
        order: number,
        run: () => void | Promise<void>,
      ) =>
        editor.addAction({
          id: 'rtl.' + id,
          label,
          precondition: 'editorLangId == verilog || editorLangId == systemverilog',
          keybindings: [key],
          keybindingContext: 'editorTextFocus',
          contextMenuGroupId: 'navigation',
          contextMenuOrder: order,
          run,
        })
      const actions = [
        action('definition', t('frontendRtlGoToDefinition'), KeyCode.F12, 1, () =>
          lookUp('definition', false),
        ),
        action('peek', t('frontendRtlPeekDefinition'), KeyMod.Alt | KeyCode.F12, 2, () =>
          lookUp('definition', true),
        ),
        action(
          'references',
          t('frontendRtlFindReferences'),
          KeyMod.Shift | KeyCode.F12,
          3,
          () => lookUp('references', true),
        ),
        action('back', t('frontendRtlGoBack'), KeyMod.Alt | KeyCode.LeftArrow, 4, () =>
          history(-1),
        ),
        action(
          'forward',
          t('frontendRtlGoForward'),
          KeyMod.Alt | KeyCode.RightArrow,
          5,
          () => history(1),
        ),
      ]
      cleanup(() => actions.forEach((item) => item.dispose()))
    },
    { immediate: true },
  )

  // Do not ask Monaco to open cross-file models. Src owns permissions and drafts.
  const decoration = editor.createDecorationsCollection()
  let pointer: Position | null = null
  let pressed: Position | null = null
  let link: Monaco.Range | undefined
  function clearLink() {
    if (link) decoration.clear()
    link = undefined
  }
  function reset() {
    pointer = pressed = null
    clearLink()
  }
  async function highlight(position: Position | null) {
    const model = editor.getModel()
    if (position && link?.containsPosition(position)) return
    clearLink()
    if (!model || !position) return
    const word = model.getWordAtPosition(position)
    if (!word) return
    const range = new monaco.Range(
      position.lineNumber,
      word.startColumn,
      position.lineNumber,
      word.endColumn,
    )
    link = range
    const answer = await query(model, position, 'definition', () => link !== range)
    if (answer?.locations?.length && link === range) {
      decoration.set([{ range, options: { inlineClassName: 'detected-link-active' } }])
    }
  }

  // Keep symbol occurrences separate from Ctrl-click links. Model changes
  // can cancel this timer without rejecting Monaco's word-highlighter promise.
  const occurrences = editor.createDecorationsCollection()
  let highlightTimer: ReturnType<typeof setTimeout> | undefined
  let highlightRequest = 0
  function clearOccurrences() {
    highlightRequest++
    clearTimeout(highlightTimer)
    occurrences.clear()
  }
  function scheduleOccurrences() {
    clearOccurrences()
    const request = highlightRequest
    highlightTimer = setTimeout(async () => {
      const model = editor.getModel()
      const position = editor.getPosition()
      if (!model || !position || !model.getWordAtPosition(position)) return
      const result = await query(
        model,
        position,
        'highlights',
        () => request !== highlightRequest,
      )
      if (!result?.locations?.length || request !== highlightRequest) return
      const path = bridge.path()
      occurrences.set(
        result.locations
          .filter((location) => location.path === path)
          .map(({ line, column, endColumn }) => ({
            range: new monaco.Range(line, column, line, endColumn),
            options: { className: 'wordHighlightText' },
          })),
      )
    }, 200)
  }
  function resetModel() {
    reset()
    clearOccurrences()
  }

  const textPosition = ({ target }: Monaco.editor.IEditorMouseEvent) =>
    target.type === monaco.editor.MouseTargetType.CONTENT_TEXT ? target.position : null
  const modified = (event: Monaco.IMouseEvent | Monaco.IKeyboardEvent) =>
    (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey
  const subscriptions = [
    completion,
    hover,
    editor.onMouseMove((e) => {
      pointer = textPosition(e)
      void highlight(modified(e.event) ? pointer : null)
    }),
    editor.onKeyDown((e) => {
      if (e.keyCode === KeyCode.Ctrl || e.keyCode === KeyCode.Meta)
        void highlight(pointer)
    }),
    editor.onKeyUp((e) => {
      if (!modified(e)) clearLink()
    }),
    editor.onMouseDown((e) => {
      pressed = e.event.leftButton && modified(e.event) ? textPosition(e) : null
    }),
    editor.onMouseUp((e) => {
      const start = pressed
      pressed = null
      const end = textPosition(e)
      if (
        start &&
        end &&
        modified(e.event) &&
        start.lineNumber === end.lineNumber &&
        start.column === end.column
      ) {
        clearLink()
        void lookUp('definition', false, end)
      }
    }),
    editor.onMouseLeave(reset),
    editor.onDidBlurEditorWidget(resetModel),
    editor.onDidFocusEditorText(scheduleOccurrences),
    editor.onDidScrollChange(reset),
    editor.onDidChangeModelContent(resetModel),
    editor.onDidChangeModel(resetModel),
    editor.onDidChangeCursorPosition(() => {
      navigation++
      scheduleOccurrences()
    }),
  ]
  return {
    dispose() {
      if (disposed) return
      disposed = true
      resetModel()
      stop()
      subscriptions.forEach((item) => item.dispose())
    },
  }
}
