import type * as Monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { useI18n } from '@/i18n'
import { attachRtlDiagnostics } from './rtlLiveDiagnostics'
import type { RtlEditorBridge, RtlIssue } from './rtlTypes'

const { t, setLocale } = useI18n()
const warning: RtlIssue = { code: 'blocking-clocked', line: 1, column: 3, endColumn: 4 }
const observation: RtlIssue = {
  code: 'wide-expression',
  line: 1,
  column: 6,
  endColumn: 7,
  count: 23,
}
const handles: Monaco.IDisposable[] = []
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  handles.splice(0).forEach((item) => item.dispose())
  vi.useRealTimers()
  setLocale('en')
})

function setup() {
  const path = ref<string | undefined>('/rtl/core.sv')
  const bridge = {
    path: () => path.value,
    query: vi.fn<RtlEditorBridge['query']>().mockResolvedValue({ issues: [warning] }),
    diagnostics: vi.fn(),
    message: vi.fn(),
    navigate: vi.fn(),
    preview: vi.fn(),
    history: vi.fn(),
  }
  const model = {
    isDisposed: vi.fn(() => false),
    getLanguageId: vi.fn(() => 'systemverilog'),
    getLineMaxColumn: vi.fn(() => 17),
    getVersionId: vi.fn(() => 1),
  }
  const hints = { set: vi.fn(), clear: vi.fn() }
  const events = new Map<string, (evt?: unknown) => void>()
  const listen = (key: string) => (handler: (evt?: unknown) => void) => {
    events.set(key, handler)
    return { dispose: () => events.delete(key) }
  }
  const fire = (key: string) => events.get(key)!({ hasChanged: () => true })
  const editor = {
    getModel: vi.fn<() => typeof model | null>(() => model),
    getOption: vi.fn(() => false),
    createDecorationsCollection: () => hints,
    onDidChangeModelContent: listen('edit'),
    onDidChangeModel: listen('model'),
    onDidChangeModelLanguage: listen('language'),
    onDidFocusEditorText: listen('focus'),
    onDidChangeConfiguration: listen('config'),
    onDidDispose: listen('dispose'),
  }
  const markers = vi.fn()
  const monaco = {
    MarkerSeverity: { Warning: 4, Info: 2 },
    editor: {
      setModelMarkers: markers,
      InjectedTextCursorStops: { Left: 2 },
      EditorOption: { readOnly: 91 },
    },
    Range: class {
      constructor(
        readonly startLineNumber: number,
        readonly startColumn: number,
        readonly endLineNumber: number,
        readonly endColumn: number,
      ) {}
    },
  }
  const handle = attachRtlDiagnostics(
    monaco as unknown as typeof Monaco,
    editor as unknown as Monaco.editor.IStandaloneCodeEditor,
    bridge,
    t,
  )
  handles.push(handle)
  return { path, bridge, model, editor, markers, hints, fire, events }
}
const advance = (ms = 550) => vi.advanceTimersByTimeAsync(ms)

describe('live RTL diagnostics', () => {
  it('debounces edits and uses a separate marker owner plus one warning-first view hint per line', async () => {
    const { bridge, model, markers, fire, hints } = setup()
    const loads = { ...observation, code: 'many-loads', line: 2 } as const
    const issues = [observation, warning, loads]
    bridge.query.mockResolvedValue({ issues })
    await advance(500)
    fire('edit')
    await advance(549)
    expect(bridge.query).not.toHaveBeenCalled()
    await advance(1)
    expect(bridge.query).toHaveBeenCalledExactlyOnceWith({
      kind: 'diagnostics',
      path: bridge.path(),
      line: 1,
      column: 1,
    })
    expect(markers).toHaveBeenCalledWith(model, 'ecos-rtl-live', [
      expect.objectContaining({
        severity: 2,
        message: t('frontendRtlWideExpression', { count: 23 }),
      }),
      expect.objectContaining({
        severity: 4,
        message: t('frontendRtlBlockingClocked'),
        startColumn: 3,
        endColumn: 4,
      }),
      expect.objectContaining({
        severity: 2,
        message: t('frontendRtlManyLoads', { count: 23 }),
      }),
    ])
    expect(hints.set.mock.calls[0][0]).toMatchObject([
      {
        range: { startLineNumber: 1, startColumn: 17, endColumn: 17 },
        options: {
          hoverMessage: { value: t('frontendRtlBlockingClocked') },
          after: { cursorStops: 2, inlineClassName: 'rtl-live-warning' },
        },
      },
      {
        options: {
          after: {
            inlineClassName: 'rtl-live-info',
            content: '  ' + t('frontendRtlManyLoadsShort', { count: 23 }),
          },
        },
      },
    ])
    expect(bridge.diagnostics).toHaveBeenCalledWith(issues)
    fire('edit')
    expect(markers).toHaveBeenLastCalledWith(model, 'ecos-rtl-live', [])
    expect(hints.clear).toHaveBeenCalledOnce()
    expect(bridge.diagnostics).toHaveBeenLastCalledWith([])
  })

  it('refreshes after focus and language changes and cleans the previous model on a tab switch', async () => {
    const { bridge, editor, markers, model, fire, hints } = setup()
    await advance()
    fire('focus')
    await advance(250)
    fire('focus')
    expect(hints.clear).not.toHaveBeenCalled()
    expect(bridge.diagnostics).toHaveBeenCalledExactlyOnceWith([warning])
    await advance()
    expect(bridge.diagnostics).not.toHaveBeenCalledWith([])
    expect(markers).not.toHaveBeenCalledWith(model, 'ecos-rtl-live', [])
    setLocale('zh-CN')
    await nextTick()
    await advance()
    expect(bridge.query).toHaveBeenCalledTimes(3)
    expect(markers).toHaveBeenLastCalledWith(model, 'ecos-rtl-live', [
      expect.objectContaining({ message: t('frontendRtlBlockingClocked') }),
    ])
    editor.getModel.mockReturnValue(null)
    fire('model')
    expect(markers).toHaveBeenLastCalledWith(model, 'ecos-rtl-live', [])
    await advance()
    expect(bridge.query).toHaveBeenCalledTimes(3)
  })

  it('waits for an available editable RTL model, then detaches and cancels queued work', async () => {
    const { path, bridge, editor, model, fire, events } = setup()
    path.value = undefined
    await advance()
    path.value = '/work/core.sv'
    editor.getOption.mockReturnValue(true)
    fire('config')
    await advance()
    editor.getOption.mockReturnValue(false)
    model.getLanguageId.mockReturnValue('cpp')
    fire('language')
    await advance()
    expect(bridge.query).not.toHaveBeenCalled()
    model.getLanguageId.mockReturnValue('verilog')
    fire('language')
    await advance()
    expect(bridge.query).toHaveBeenCalledOnce()
    fire('edit')
    fire('dispose')
    await advance()
    expect(events.size).toBe(0)
    expect(bridge.query).toHaveBeenCalledOnce()
  })

  it.each(['edit', 'model', 'version', 'dispose'])(
    'discards stale results after %s',
    async (event) => {
      const { bridge, model, markers, hints, fire } = setup()
      const pending = Promise.withResolvers<{ issues: RtlIssue[] }>()
      bridge.query.mockReturnValueOnce(pending.promise)
      await advance()
      expect(bridge.query).toHaveBeenCalledOnce()
      if (event === 'version') model.getVersionId.mockReturnValue(2)
      else fire(event)
      pending.resolve({ issues: [warning] })
      await advance(0)
      expect(hints.set).not.toHaveBeenCalled()
      expect(markers).not.toHaveBeenCalled()
      expect(bridge.diagnostics).not.toHaveBeenCalled()
    },
  )
})
