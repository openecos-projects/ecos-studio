import type * as Monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { useI18n } from '@/i18n'
import { RtlIndex } from './rtlIndex'
import { attachRtlMonaco } from './rtlMonaco'
import type { RtlEditorBridge } from './rtlTypes'

const point = { lineNumber: 2, column: 5 }
const target = { path: '/rtl/sub.sv', line: 7, column: 2, endColumn: 5 }
const active = { isCancellationRequested: false }
const disposables: Monaco.IDisposable[] = []
const { setLocale } = useI18n()
afterEach(() => {
  disposables.splice(0).forEach((item) => item.dispose())
  vi.useRealTimers()
  setLocale('en')
})

function setup() {
  const bridge = {
    path: () => '/rtl/top.sv',
    query: vi.fn<RtlEditorBridge['query']>().mockResolvedValue({ locations: [target] }),
    navigate: vi.fn(),
    preview: vi.fn(),
    history: vi.fn(),
    message: vi.fn(),
  }
  const model = {
    getVersionId: vi.fn(() => 1),
    getLanguageId: vi.fn(() => 'systemverilog'),
    isDisposed: () => false,
    getWordAtPosition: vi.fn(() => ({ word: 'al', startColumn: 3, endColumn: 5 })),
  }
  const actions = new Map<string, Monaco.editor.IActionDescriptor>()
  const decoration = { clear: vi.fn(), set: vi.fn() }
  const occurrences = { clear: vi.fn(), set: vi.fn() }
  const events = new Map<string, (value?: unknown) => void>()
  const event = (name: string) => (callback: (value?: unknown) => void) => {
    events.set(name, callback)
    return { dispose: () => events.delete(name) }
  }
  const editor = {
    getPosition: () => point,
    getModel: vi.fn(() => model),
    getOption: vi.fn(() => false),
    createDecorationsCollection: vi.fn(() => occurrences).mockReturnValueOnce(decoration),
    addAction(action: Monaco.editor.IActionDescriptor) {
      actions.set(action.id, action)
      return { dispose: () => actions.delete(action.id) }
    },
    onMouseMove: event('move'),
    onMouseDown: event('down'),
    onMouseUp: event('up'),
    onMouseLeave: event('leave'),
    onKeyDown: event('keyDown'),
    onKeyUp: event('keyUp'),
    onDidBlurEditorWidget: event('blur'),
    onDidFocusEditorText: event('focus'),
    onDidScrollChange: event('scroll'),
    onDidChangeModel: event('model'),
    onDidChangeModelContent: event('edit'),
    onDidChangeCursorPosition: event('cursor'),
  }
  const completion = vi.fn(
    (_languages: string[], _provider: Monaco.languages.CompletionItemProvider) => ({
      dispose: vi.fn(),
    }),
  )
  const hover = vi.fn(
    (_languages: string[], _provider: Monaco.languages.HoverProvider) => ({
      dispose: vi.fn(),
    }),
  )
  const monaco = {
    languages: {
      CompletionItemKind: { Module: 8, Field: 3 },
      CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
      registerCompletionItemProvider: completion,
      registerHoverProvider: hover,
    },
    KeyMod: { Alt: 512, Shift: 1024 },
    KeyCode: { F12: 70, LeftArrow: 15, RightArrow: 17, Ctrl: 5, Meta: 57 },
    editor: { EditorOption: { readOnly: 91 }, MouseTargetType: { CONTENT_TEXT: 6 } },
    Range: class {
      constructor(
        readonly startLineNumber: number,
        readonly startColumn: number,
        readonly endLineNumber: number,
        readonly endColumn: number,
      ) {}
      containsPosition(p: typeof point) {
        return (
          p.lineNumber === this.startLineNumber &&
          p.column >= this.startColumn &&
          p.column <= this.endColumn
        )
      }
    },
  }
  const instance = editor as unknown as Monaco.editor.IStandaloneCodeEditor
  const handle = attachRtlMonaco(monaco as unknown as typeof Monaco, instance, bridge)
  disposables.push(handle)
  const run = (id: string) => actions.get('rtl.' + id)!.run(instance)
  const complete = (source = model, token = active) =>
    completion.mock.calls[0][1].provideCompletionItems(
      source as unknown as Monaco.editor.ITextModel,
      point as Monaco.Position,
      { triggerKind: 0 },
      token as Monaco.CancellationToken,
    )
  const tooltip = () =>
    hover.mock.calls[0][1].provideHover(
      model as unknown as Monaco.editor.ITextModel,
      point as Monaco.Position,
      active as Monaco.CancellationToken,
    )
  const fire = (name: string, value?: unknown) => events.get(name)!(value)
  return {
    bridge,
    editor,
    model,
    handle,
    actions,
    run,
    complete,
    tooltip,
    decoration,
    occurrences,
    events,
    fire,
    completion,
    hover,
  }
}

describe('RTL editor interactions', () => {
  it('routes definitions, previews, references and history to the source workspace', async () => {
    const { run, bridge, actions } = setup()
    expect(actions.get('rtl.peek')).toMatchObject({
      keybindings: [512 | 70],
      contextMenuGroupId: 'navigation',
    })
    await run('definition')
    expect(bridge.query).toHaveBeenCalledWith({
      kind: 'definition',
      path: '/rtl/top.sv',
      line: 2,
      column: 5,
    })
    expect(bridge.navigate).toHaveBeenCalledWith(target)
    await run('peek')
    expect(bridge.preview).toHaveBeenCalledWith('definition', [target])
    await run('references')
    expect(bridge.preview).toHaveBeenCalledWith('references', [target])
    const candidates = [target, { ...target, path: '/rtl/second/sub.sv' }]
    bridge.query.mockResolvedValueOnce({ locations: candidates })
    await run('definition')
    expect(bridge.preview).toHaveBeenLastCalledWith('definition', candidates)
    await run('back')
    await run('forward')
    expect(bridge.history.mock.calls).toEqual([[-1], [1]])
    expect(bridge.navigate).toHaveBeenCalledTimes(1)
  })

  it('updates menu labels and reports missing symbols without changing the active tab', async () => {
    const { actions, run, bridge } = setup()
    bridge.query.mockResolvedValue({})
    await run('definition')
    expect(bridge.message).toHaveBeenCalledWith('No definition found here.')
    setLocale('zh-CN')
    await nextTick()
    expect(actions.get('rtl.peek')?.label).toBe(useI18n().t('frontendRtlPeekDefinition'))
    await run('references')
    expect(bridge.message).toHaveBeenCalledWith(useI18n().t('frontendRtlNoReferences'))
    expect(bridge.preview).not.toHaveBeenCalled()
    expect(bridge.navigate).not.toHaveBeenCalled()
  })

  it('limits suggestions to the correct editable model and inserts snippets over the typed prefix', async () => {
    const { complete, bridge, editor } = setup()
    const other = setup()
    await complete(other.model)
    editor.getOption.mockReturnValueOnce(true)
    await complete()
    expect(bridge.query).not.toHaveBeenCalled()
    const item = {
      label: 'alu',
      detail: 'alu.sv',
      insertText: 'alu ${1:u_alu} ($0);',
      snippet: true,
      kind: 'module',
    } as const
    bridge.query.mockResolvedValue({ completions: [item] })
    const answer = await complete()
    expect(answer?.suggestions[0]).toMatchObject({
      label: 'alu',
      kind: 8,
      insertTextRules: 4,
      insertText: item.insertText,
      range: { startLineNumber: 2, startColumn: 3, endLineNumber: 2, endColumn: 5 },
    })
    const token = { isCancellationRequested: false }
    const pending = complete(undefined, token)
    token.isCancellationRequested = true
    expect(await pending).toBeUndefined()
  })

  it('replaces the whole port name at .di|n() while keeping the existing parentheses', async () => {
    const { complete, bridge, model } = setup()
    const line = ' .din()'
    const index = new RtlIndex(
      [
        { path: target.path, text: 'module sub(input logic din); endmodule' },
        {
          path: bridge.path(),
          text: ['module top; sub u0(', line, '); endmodule'].join('\n'),
        },
      ],
      [],
    )
    model.getWordAtPosition.mockReturnValue({ word: 'din', startColumn: 3, endColumn: 6 })
    bridge.query.mockImplementation(async (request) => index.query(request))
    const item = (await complete())?.suggestions.find(
      (candidate) => candidate.label === 'din',
    )
    if (!item || !('startColumn' in item.range))
      throw new Error('Expected a port completion')
    expect(
      line.slice(0, item.range.startColumn - 1) +
        item.insertText +
        line.slice(item.range.endColumn - 1),
    ).toBe(' .din()')
    expect(item.insertTextRules).toBeUndefined()
  })

  it('ignores a delayed definition after moving the cursor', async () => {
    const { bridge, fire, run } = setup()
    const lookup = Promise.withResolvers<{ locations: (typeof target)[] }>()
    bridge.query.mockReturnValueOnce(lookup.promise)
    const pending = run('definition')
    fire('cursor')
    lookup.resolve({ locations: [target] })
    await pending
    expect(bridge.navigate).not.toHaveBeenCalled()
    expect(bridge.message).not.toHaveBeenCalled()
  })

  it('renders source text as untrusted code, even with embedded Markdown fences', async () => {
    const { bridge, tooltip } = setup()
    const hover = 'wire a;\n```\n[link](command:x)'
    bridge.query.mockResolvedValue({ hover })
    expect((await tooltip())?.contents).toEqual([
      { value: '````\n' + hover + '\n````', isTrusted: false },
    ])
  })

  it('ignores stale lookups on edit, new command, tab switch and disposal', async () => {
    const { run, editor, model, bridge, handle, events, actions, completion, hover } =
      setup()
    const beforeEdit = run('definition')
    model.getVersionId.mockReturnValue(2)
    await beforeEdit
    await Promise.all([run('definition'), run('references')])
    expect(bridge.preview).toHaveBeenCalledOnce()
    const beforeSwitch = run('definition')
    editor.getModel.mockReturnValue({ ...model })
    await beforeSwitch
    const beforeDispose = run('definition')
    handle.dispose()
    await beforeDispose
    expect(bridge.navigate).not.toHaveBeenCalled()
    expect(events.size).toBe(0)
    expect(actions.size).toBe(0)
    expect(completion.mock.results[0].value.dispose).toHaveBeenCalledOnce()
    expect(hover.mock.results[0].value.dispose).toHaveBeenCalledOnce()
  })

  it('debounces the caret and highlights only the current document without changing links', async () => {
    vi.useFakeTimers()
    const { bridge, fire, decoration, occurrences } = setup()
    const local = { ...target, path: bridge.path() }
    bridge.query.mockResolvedValue({ locations: [local, target] })
    fire('focus')
    await vi.advanceTimersByTimeAsync(150)
    fire('cursor')
    await vi.advanceTimersByTimeAsync(199)
    expect(bridge.query).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(bridge.query).toHaveBeenCalledExactlyOnceWith({
      kind: 'highlights',
      path: local.path,
      line: 2,
      column: 5,
    })
    expect(occurrences.set).toHaveBeenCalledWith([
      {
        range: expect.objectContaining({
          startLineNumber: 7,
          startColumn: 2,
          endLineNumber: 7,
          endColumn: 5,
        }),
        options: { className: 'wordHighlightText' },
      },
    ])
    fire('leave')
    expect(decoration.set).not.toHaveBeenCalled()
    occurrences.clear.mockClear()
    fire('edit')
    expect(occurrences.clear).toHaveBeenCalledOnce()
  })

  it.each(['edit', 'model', 'blur', 'dispose'])(
    'cancels queued and in-flight symbol highlights on %s',
    async (event) => {
      vi.useFakeTimers()
      const { bridge, fire, handle, occurrences } = setup()
      const lookup = Promise.withResolvers<{ locations: (typeof target)[] }>()
      bridge.query.mockReturnValueOnce(lookup.promise)
      fire('cursor')
      await vi.advanceTimersByTimeAsync(200)
      expect(bridge.query).toHaveBeenCalledOnce()
      fire('cursor')
      if (event === 'dispose') handle.dispose()
      else fire(event)
      lookup.resolve({ locations: [{ ...target, path: bridge.path() }] })
      await vi.advanceTimersByTimeAsync(250)
      expect(bridge.query).toHaveBeenCalledOnce()
      expect(occurrences.set).not.toHaveBeenCalled()
    },
  )

  it.each(['ctrlKey', 'metaKey'])(
    'shows a theme link only for resolved symbols and follows a %s click',
    async (modifier) => {
      const { fire, decoration, bridge } = setup()
      const e = {
        event: { [modifier]: true, leftButton: true },
        target: { type: 6, position: point },
      }
      fire('move', e)
      fire('leave')
      await vi.waitFor(() => expect(bridge.query).toHaveBeenCalledOnce())
      expect(decoration.set).not.toHaveBeenCalled()
      fire('move', e)
      fire('move', e)
      await vi.waitFor(() =>
        expect(decoration.set).toHaveBeenCalledWith([
          expect.objectContaining({
            options: { inlineClassName: 'detected-link-active' },
          }),
        ]),
      )
      expect(bridge.query).toHaveBeenCalledTimes(2)
      fire('down', e)
      fire('up', e)
      await vi.waitFor(() => expect(bridge.navigate).toHaveBeenCalledWith(target))
      expect(decoration.clear).toHaveBeenCalled()
    },
  )
})
