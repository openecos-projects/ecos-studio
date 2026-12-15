const editingSurface =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), .monaco-editor, .xterm'

export function getShellShortcut(
  event: KeyboardEvent,
  overlayOpen: boolean,
): 'palette' | 'terminal' | 'shortcuts' | undefined {
  if (event.defaultPrevented || event.isComposing || event.altKey) return
  const key = event.key.toLowerCase()
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && key === 'k') return 'palette'
  if (
    (event.ctrlKey || (event.metaKey && /Mac/i.test(navigator.platform))) &&
    !event.shiftKey &&
    (key === '`' || event.code === 'Backquote')
  )
    return 'terminal'

  if (key !== '?' || event.ctrlKey || event.metaKey || overlayOpen) return
  const origin = event.target
  if (origin instanceof Element && origin.closest(editingSurface)) return
  return 'shortcuts'
}
