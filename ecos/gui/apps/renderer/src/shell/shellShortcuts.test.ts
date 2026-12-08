// @vitest-environment happy-dom

import { describe, expect, it, vi } from 'vitest'
import { getShellShortcut } from './shellShortcuts'

function dispatchShortcut(
  target: HTMLElement,
  key: string,
  options: KeyboardEventInit = {},
  overlay = false,
) {
  let result: ReturnType<typeof getShellShortcut>
  target.addEventListener(
    'keydown',
    (event) => {
      result = getShellShortcut(event, overlay)
    },
    { once: true },
  )
  target.dispatchEvent(new KeyboardEvent('keydown', { ...options, key }))
  return result
}

describe('shell keyboard shortcuts', () => {
  it('handles Ctrl+K, Cmd+K and Ctrl+backquote in editor surfaces', () => {
    const input = document.createElement('input')
    expect(dispatchShortcut(input, 'k', { ctrlKey: true })).toBe('palette')
    expect(dispatchShortcut(input, 'K', { metaKey: true })).toBe('palette')
    expect(dispatchShortcut(input, 'Dead', { ctrlKey: true, code: 'Backquote' })).toBe(
      'terminal',
    )
    expect(
      dispatchShortcut(input, 'k', { ctrlKey: true, shiftKey: true }),
    ).toBeUndefined()
    expect(
      dispatchShortcut(input, 'k', { ctrlKey: true, isComposing: true }),
    ).toBeUndefined()
  })

  it('opens the terminal with Command and backquote on macOS', () => {
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    try {
      expect(
        dispatchShortcut(document.createElement('div'), '`', { metaKey: true }),
      ).toBe('terminal')
    } finally {
      platform.mockRestore()
    }
  })

  it('handles question mark only outside editing surfaces and shell overlays', () => {
    const div = document.createElement('div')
    expect(dispatchShortcut(div, '?', { shiftKey: true })).toBe('shortcuts')
    expect(dispatchShortcut(div, '?', {}, true)).toBeUndefined()
    for (const tag of ['input', 'textarea', 'select']) {
      expect(dispatchShortcut(document.createElement(tag), '?')).toBeUndefined()
    }
    for (const className of ['monaco-editor', 'xterm']) {
      div.className = className
      const child = div.appendChild(document.createElement('span'))
      expect(dispatchShortcut(child, '?')).toBeUndefined()
    }
    div.className = ''
    div.setAttribute('contenteditable', 'true')
    expect(dispatchShortcut(div, '?')).toBeUndefined()
  })
})
