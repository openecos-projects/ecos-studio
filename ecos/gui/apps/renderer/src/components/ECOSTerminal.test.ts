// @vitest-environment happy-dom

import { flushPromises, mount } from '@vue/test-utils'
import type { ITerminalOptions } from '@xterm/xterm'
import { afterEach, describe, expect, it, vi } from 'vitest'

const testState = vi.hoisted(() => {
  class FakeTerminal {
    static instances: FakeTerminal[] = []

    readonly element = document.createElement('div')
    readonly cols = 80
    readonly rows = 24
    readonly selectionListeners: Array<() => void> = []
    readonly paste = vi.fn()
    readonly clear = vi.fn()
    readonly focus = vi.fn()
    readonly dispose = vi.fn()
    selection = ''

    constructor(readonly options: ITerminalOptions) {
      FakeTerminal.instances.push(this)
    }

    loadAddon() {}

    onData() {
      return { dispose: vi.fn() }
    }

    onSelectionChange(listener: () => void) {
      this.selectionListeners.push(listener)
      return {
        dispose: () => {
          const index = this.selectionListeners.indexOf(listener)
          if (index >= 0) this.selectionListeners.splice(index, 1)
        },
      }
    }

    getSelection() {
      return this.selection
    }

    open(parent: HTMLElement) {
      parent.append(this.element)
    }

    readonly write = vi.fn()

    readonly writeln = vi.fn()

    scrollToBottom() {}
  }

  return {
    FakeTerminal,
    findNext: vi.fn(),
    findPrevious: vi.fn(),
    clearDecorations: vi.fn(),
    desktopApi: {
      shell: {
        onData: vi.fn(
          (_callback: (event: { sessionId: string; data: string }) => void) => () =>
            undefined,
        ),
        onExit: vi.fn(
          (_callback: (event: { sessionId: string; exitCode: number }) => void) => () =>
            undefined,
        ),
        createSession: vi.fn(),
        resize: vi.fn(),
        write: vi.fn(),
        kill: vi.fn(),
      },
    },
  }
})

vi.mock('@xterm/xterm', () => ({
  Terminal: testState.FakeTerminal,
}))
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}))
vi.mock('@xterm/addon-search', () => ({
  SearchAddon: class {
    findNext = testState.findNext
    findPrevious = testState.findPrevious
    clearDecorations = testState.clearDecorations
  },
}))
vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class {},
}))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => testState.desktopApi,
}))

import ECOSTerminal from './ECOSTerminal.vue'

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')

function setClipboard(clipboard: Clipboard) {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: clipboard,
  })
}

afterEach(() => {
  testState.FakeTerminal.instances.length = 0
  if (originalClipboard) {
    Object.defineProperty(navigator, 'clipboard', originalClipboard)
  } else {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined,
    })
  }
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

function mountTerminal(expanded = false) {
  testState.desktopApi.shell.createSession.mockResolvedValue({
    sessionId: 'shell',
    shell: '/bin/bash',
  })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0)
    return 0
  })

  return mount(ECOSTerminal, {
    props: {
      expanded,
      maximized: false,
      projectPath: null,
      themeName: 'light',
    },
  })
}

describe('ECOSTerminal directory navigation', () => {
  it('changes directory via the PTY, lists once and leaves existing sessions alone', async () => {
    const wrapper = mountTerminal()
    const shell = testState.desktopApi.shell
    const path = "/projects/chip's $design; test"
    await wrapper.setProps({
      projectPath: '/active',
      expanded: true,
      directoryRequest: { path },
    })
    await flushPromises()
    expect(shell.createSession).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ cwd: path }),
    )
    expect(shell.write).toHaveBeenCalledExactlyOnceWith('shell', 'ls -l\r')
    expect(wrapper.get('.terminal-cwd').text()).toBe(path)
    expect(wrapper.findAll('[role="tab"]')).toHaveLength(1)

    await wrapper.setProps({ expanded: false })
    await wrapper.setProps({ expanded: true })
    await flushPromises()
    expect(shell.write).toHaveBeenCalledOnce()
    shell.createSession.mockResolvedValueOnce({ sessionId: 'second', shell: '/bin/bash' })
    await wrapper.setProps({ directoryRequest: { path } })
    await flushPromises()
    expect(shell.write).toHaveBeenLastCalledWith('second', 'ls -l\r')
    expect(wrapper.findAll('[role="tab"]')).toHaveLength(2)
    expect(testState.FakeTerminal.instances[1].focus).toHaveBeenCalled()
    expect(shell.kill).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('preserves a new active tab while another tab is waiting for its PTY to stop', async () => {
    const wrapper = mountTerminal(true)
    await flushPromises()
    const shell = testState.desktopApi.shell
    let finish!: () => void
    shell.kill.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve
      }),
    )
    await wrapper.get('.terminal-session-delete').trigger('click')
    shell.createSession.mockResolvedValueOnce({ sessionId: 'new', shell: '/bin/zsh' })
    await wrapper.get('.terminal-actions button').trigger('click')
    await flushPromises()
    finish()
    await flushPromises()
    expect(wrapper.findAll('[role="tab"]')).toHaveLength(1)
    expect(wrapper.get('[role="tab"][aria-selected="true"]').text()).toContain('zsh')
    expect(wrapper.emitted('collapse')).toBeUndefined()
    wrapper.unmount()
    expect(shell.kill).toHaveBeenLastCalledWith('new')
  })

  it('bounds both startup data and the number of pending PTYs', async () => {
    const shell = testState.desktopApi.shell
    let start!: (value: unknown) => void
    shell.createSession.mockReturnValueOnce(
      new Promise((resolve) => {
        start = resolve
      }),
    )
    const wrapper = mountTerminal(true)
    await flushPromises()
    const data = shell.onData.mock.lastCall![0]
    data({ sessionId: 'shell', data: 'evicted' })
    for (let i = 0; i < 32; i++) data({ sessionId: `unknown-${i}`, data: 'buffered' })
    const output = 'x'.repeat(512 * 1024) + 'tail'
    data({ sessionId: 'shell', data: output })
    start({ sessionId: 'shell', shell: '/bin/bash' })
    await flushPromises()
    const written = testState.FakeTerminal.instances[0].write.mock.calls[0][0] as string
    expect(written.length).toBeLessThan(output.length)
    expect(written.endsWith('tail')).toBe(true)
    wrapper.unmount()
  })

  it('drops pre-start output on exit', async () => {
    const shell = testState.desktopApi.shell
    let start!: (value: unknown) => void
    shell.createSession.mockReturnValueOnce(
      new Promise((resolve) => {
        start = resolve
      }),
    )
    const wrapper = mountTerminal(true)
    await flushPromises()
    const data = shell.onData.mock.lastCall![0]
    data({ sessionId: 'shell', data: 'stale' })
    shell.onExit.mock.lastCall![0]({ sessionId: 'shell', exitCode: 0 })
    data({ sessionId: 'shell', data: 'fresh' })
    start({ sessionId: 'shell', shell: '/bin/bash' })
    await flushPromises()
    expect(testState.FakeTerminal.instances[0].write).toHaveBeenCalledExactlyOnceWith(
      'fresh',
      expect.any(Function),
    )
    wrapper.unmount()
  })

  it('cancels pending layout work without scheduling new frames during teardown', async () => {
    const wrapper = mountTerminal()
    const schedule = vi.fn(() => 23)
    const cancel = vi.fn()
    vi.stubGlobal('requestAnimationFrame', schedule)
    vi.stubGlobal('cancelAnimationFrame', cancel)
    try {
      await wrapper.setProps({ expanded: true })
      await flushPromises()
      const count = schedule.mock.calls.length
      wrapper.unmount()
      expect(cancel).toHaveBeenCalledWith(23)
      expect(schedule).toHaveBeenCalledTimes(count)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('kills a late PTY without replaying buffered data or focusing a disposed terminal', async () => {
    const shell = testState.desktopApi.shell
    let start!: (value: unknown) => void
    shell.createSession.mockReturnValueOnce(
      new Promise((resolve) => {
        start = resolve
      }),
    )
    const wrapper = mountTerminal(true)
    await flushPromises()
    shell.onData.mock.lastCall![0]({ sessionId: 'late', data: 'buffered' })
    const terminal = testState.FakeTerminal.instances[0]
    wrapper.unmount()
    start({ sessionId: 'late', shell: '/bin/bash' })
    await flushPromises()
    expect(shell.kill).toHaveBeenCalledExactlyOnceWith('late')
    expect(terminal.write).not.toHaveBeenCalled()
    expect(terminal.focus).not.toHaveBeenCalled()
    expect(terminal.dispose).toHaveBeenCalledOnce()
  })

  it('shows a startup failure without listing a different directory', async () => {
    const wrapper = mountTerminal()
    const shell = testState.desktopApi.shell
    shell.createSession.mockRejectedValueOnce(new Error('Missing directory'))
    await wrapper.setProps({ expanded: true, directoryRequest: { path: '/missing' } })
    await flushPromises()
    expect(shell.write).not.toHaveBeenCalled()
    expect(testState.FakeTerminal.instances[0].writeln).toHaveBeenCalledWith(
      '[error] Missing directory',
    )
    wrapper.unmount()
  })
})

describe('ECOSTerminal clipboard behavior', () => {
  it('leaves the clipboard alone when xterm reports a selection change', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    setClipboard({ writeText, readText: vi.fn() } as unknown as Clipboard)
    const wrapper = mountTerminal()
    await flushPromises()

    const terminal = testState.FakeTerminal.instances[0]
    terminal.selection = 'selected output'
    terminal.selectionListeners[0]?.()
    await flushPromises()

    expect(terminal.selectionListeners).toHaveLength(0)
    expect(writeText).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('opens a context menu and performs clipboard actions only when selected', async () => {
    const readText = vi.fn().mockResolvedValue('command from clipboard')
    const writeText = vi.fn().mockResolvedValue(undefined)
    setClipboard({ writeText, readText } as unknown as Clipboard)
    const wrapper = mountTerminal(true)
    await flushPromises()

    const terminal = testState.FakeTerminal.instances[0]!
    const removeListener = vi.spyOn(terminal.element, 'removeEventListener')
    const openMenu = async () => {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      expect(terminal.element.dispatchEvent(event)).toBe(false)
      await flushPromises()
    }
    const action = (label: string) =>
      wrapper.findAll('[role="menuitem"]').find((item) => item.text() === label)!

    await openMenu()
    expect(action('Copy').attributes('disabled')).toBeDefined()
    expect(readText).not.toHaveBeenCalled()
    expect(terminal.paste).not.toHaveBeenCalled()
    document.dispatchEvent(new Event('pointerdown'))
    await flushPromises()
    expect(wrapper.find('[role="menu"]').exists()).toBe(false)

    terminal.selection = 'selected output'
    await openMenu()
    await action('Copy').trigger('click')
    expect(writeText).toHaveBeenCalledExactlyOnceWith('selected output')
    expect(wrapper.find('[role="menu"]').exists()).toBe(false)

    await openMenu()
    await action('Paste').trigger('click')
    await flushPromises()
    expect(terminal.paste).toHaveBeenCalledExactlyOnceWith('command from clipboard')

    await openMenu()
    await action('Clear').trigger('click')
    expect(terminal.clear).toHaveBeenCalledOnce()

    await openMenu()
    await action('Find').trigger('click')
    expect(wrapper.find('[role="search"]').exists()).toBe(true)
    expect(wrapper.find('[role="menu"]').exists()).toBe(false)

    await openMenu()
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }),
    )
    await flushPromises()
    expect(wrapper.find('[role="menu"]').exists()).toBe(false)

    wrapper.unmount()
    expect(removeListener).toHaveBeenCalledWith('contextmenu', expect.any(Function), true)
    expect(removeListener).toHaveBeenCalledWith('keydown', expect.any(Function), true)
  })

  it('finds next and previous matches with the selected options and restores terminal focus', async () => {
    const wrapper = mountTerminal(true)
    await flushPromises()
    const terminal = testState.FakeTerminal.instances[0]!
    await wrapper.get('.terminal-actions [aria-label="Find"]').trigger('click')
    const input = wrapper.get('input[type="search"]')
    await input.setValue('step_[0-9]{1,4}')
    await wrapper.get('[aria-label="Case sensitive"]').trigger('click')
    await wrapper.get('[aria-label="Regular expression"]').trigger('click')
    await input.trigger('keydown', { key: 'Enter' })
    expect(testState.findNext).toHaveBeenLastCalledWith('step_[0-9]{1,4}', {
      caseSensitive: true,
      regex: true,
    })
    await input.trigger('keydown', { key: 'Enter', shiftKey: true })
    expect(testState.findPrevious).toHaveBeenLastCalledWith('step_[0-9]{1,4}', {
      caseSensitive: true,
      regex: true,
    })
    testState.findNext.mockClear()
    testState.findPrevious.mockClear()
    for (const pattern of [
      '.*',
      '.+',
      'a+',
      'a*',
      'a{1,}',
      'a{1,100}',
      '(a+)+$',
      '(a{1,4}){1,4}',
    ]) {
      await input.setValue(pattern)
      expect(input.attributes('aria-invalid')).toBe('true')
      expect(wrapper.get('[role="status"]').text()).toMatch(
        /bounded repeats|complexity limit/,
      )
      await input.trigger('keydown', { key: 'Enter' })
      await input.trigger('keydown', { key: 'Enter', shiftKey: true })
    }
    expect(testState.findNext).not.toHaveBeenCalled()
    expect(testState.findPrevious).not.toHaveBeenCalled()
    for (const pattern of ['err|warn', 'step_[0-9]{1,4}', 'M[1-6]']) {
      await input.setValue(pattern)
      expect(input.attributes('aria-invalid')).toBe('false')
      await input.trigger('keydown', { key: 'Enter', shiftKey: true })
      expect(testState.findNext).toHaveBeenLastCalledWith(pattern, {
        caseSensitive: true,
        regex: true,
      })
      expect(testState.findPrevious).toHaveBeenLastCalledWith(pattern, {
        caseSensitive: true,
        regex: true,
      })
    }
    terminal.focus.mockClear()
    await input.trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('[role="search"]').exists()).toBe(false)
    expect(terminal.focus).toHaveBeenCalledOnce()

    for (const modifier of [{ altKey: true }, { metaKey: true }]) {
      const unrelated = new KeyboardEvent('keydown', {
        key: 'F',
        ctrlKey: true,
        shiftKey: true,
        ...modifier,
        cancelable: true,
      })
      expect(terminal.element.dispatchEvent(unrelated)).toBe(true)
    }
    expect(wrapper.find('[role="search"]').exists()).toBe(false)
    const shortcut = new KeyboardEvent('keydown', {
      key: 'F',
      ctrlKey: true,
      shiftKey: true,
      cancelable: true,
    })
    expect(terminal.element.dispatchEvent(shortcut)).toBe(false)
    await flushPromises()
    expect(wrapper.find('[role="search"]').exists()).toBe(true)
    wrapper.unmount()
  })
})

it('clamps the measured context menu to the visible terminal bounds', async () => {
  const wrapper = mountTerminal(true)
  await flushPromises()
  const terminal = testState.FakeTerminal.instances[0]!
  const host = wrapper.element as HTMLElement
  const hostBounds = vi
    .spyOn(host, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(40, 40, 420, 240))
  const nativeMeasure = HTMLElement.prototype.getBoundingClientRect
  const measure = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('terminal-menu')) return new DOMRect(0, 0, 190, 145)
      return nativeMeasure.call(this)
    })
  try {
    terminal.element.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: 458,
        clientY: 278,
      }),
    )
    await flushPromises()
    const menu = wrapper.get<HTMLElement>('[role="menu"]').element
    expect(menu.style.left).toBe('230px')
    expect(menu.style.top).toBe('95px')
  } finally {
    measure.mockRestore()
    hostBounds.mockRestore()
    wrapper.unmount()
  }
})

it('bounds native reverse search steps on a 10,000-character wrapped line', async () => {
  const { Terminal } =
    await vi.importActual<typeof import('@xterm/xterm')>('@xterm/xterm')
  const { SearchAddon } =
    await vi.importActual<typeof import('@xterm/addon-search')>('@xterm/addon-search')
  const terminal = new Terminal({ cols: 80, rows: 24, scrollback: 200 })
  const addon = new SearchAddon()
  // The real terminal buffer and search engine work without mounting xterm's selection UI.
  const select = vi.spyOn(terminal, 'select').mockImplementation(() => undefined)
  terminal.loadAddon(addon)
  try {
    const pattern = 'a{1,32}'
    const line = 'a'.repeat(10_000)
    await new Promise<void>((resolve) => terminal.write(line, resolve))
    expect(terminal.buffer.active.getLine(1)?.isWrapped).toBe(true)

    const exec = RegExp.prototype.exec
    let steps = 0
    let longestMatch = 0
    RegExp.prototype.exec = function (input) {
      const match = exec.call(this, input)
      if (this.source === pattern) {
        steps++
        if (match) longestMatch = Math.max(longestMatch, match[0].length)
      }
      return match
    }
    let found: boolean
    try {
      found = addon.findPrevious(pattern, { regex: true })
    } finally {
      RegExp.prototype.exec = exec
    }
    expect(found).toBe(true)
    expect(select).toHaveBeenCalledOnce()
    expect(longestMatch).toBe(32)
    expect(steps).toBeGreaterThanOrEqual(line.length)
    expect(steps).toBeLessThanOrEqual(line.length + 1)
  } finally {
    terminal.dispose()
  }
})

it('updates an existing terminal when the preset or mode changes', async () => {
  const wrapper = mountTerminal(true)
  try {
    await flushPromises()
    const terminal = testState.FakeTerminal.instances[0]!
    expect(terminal.options.theme?.background).toBe('#F4F5F7')

    await wrapper.setProps({ themePreset: 'foundry-emerald' })
    expect(terminal.options.theme?.background).toBe('#F6F8F8')
    expect(terminal.options.theme?.cursor).toBe('#008975')

    await wrapper.setProps({ themeName: 'dark' })
    expect(terminal.options.theme?.background).toBe('#18181C')
    expect(terminal.options.theme?.cursor).toBe('#14B8A6')
    expect(testState.FakeTerminal.instances).toEqual([terminal])
  } finally {
    wrapper.unmount()
  }
})
