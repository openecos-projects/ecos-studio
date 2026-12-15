import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef, type Ref } from 'vue'
import type { Terminal } from '@xterm/xterm'
import type { SearchAddon } from '@xterm/addon-search'
import { copyTerminalSelection, readTerminalClipboard } from './terminalClipboard'

interface TerminalTarget {
  terminal: Terminal
  searchAddon: SearchAddon
}

export function useTerminalTools(
  panel: Ref<HTMLElement | null>,
  active: Readonly<Ref<TerminalTarget | null>>,
  expanded: () => boolean,
) {
  let disposed = false
  const findOpen = ref(false)
  const findBar = ref<{ focus: () => void } | null>(null)
  const menuElement = ref<HTMLElement | null>(null)
  const menu = shallowRef<{
    left: number
    top: number
    maxWidth: number
    maxHeight: number
    selection: string
    target: TerminalTarget
  } | null>(null)

  async function openFind(): Promise<void> {
    findOpen.value = true
    await nextTick()
    findBar.value?.focus()
  }

  function closeFind(refocus = true): void {
    if (!findOpen.value) return
    active.value?.searchAddon.clearDecorations()
    findOpen.value = false
    if (refocus) active.value?.terminal.focus()
  }

  function closeMenu(refocus = false): void {
    const target = menu.value?.target
    menu.value = null
    if (refocus) target?.terminal.focus()
  }

  function closeMenuOutside(event: PointerEvent): void {
    if (!menuElement.value?.contains(event.target as Node)) closeMenu()
  }

  function onMenuKeyDown(event: KeyboardEvent): void {
    if (!menu.value) return
    if (event.key === 'Tab') {
      closeMenu(true)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeMenu(true)
      return
    }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    const buttons = Array.from(
      menuElement.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ??
        [],
    )
    if (!buttons.length) return
    event.preventDefault()
    event.stopPropagation()
    const activeIndex = buttons.findIndex((button) => button === document.activeElement)
    let index = 0
    if (event.key === 'End') index = buttons.length - 1
    if (event.key === 'ArrowUp')
      index = (activeIndex - 1 + buttons.length) % buttons.length
    if (event.key === 'ArrowDown') index = (activeIndex + 1) % buttons.length
    buttons[index]?.focus()
  }

  function bindTerminalTools(target: TerminalTarget): () => void {
    const element = target.terminal.element
    if (!element) return () => undefined

    const onContextMenu = async (event: MouseEvent) => {
      if (!expanded() || active.value !== target) return
      event.preventDefault()
      event.stopPropagation()
      const host = panel.value
      if (!host) return
      const bounds = host.getBoundingClientRect()
      const originX = bounds.left + host.clientLeft
      const originY = bounds.top + host.clientTop
      const left = Math.max(0, originX)
      const top = Math.max(0, originY)
      const right = Math.min(window.innerWidth, bounds.right)
      const bottom = Math.min(window.innerHeight, bounds.bottom)
      const context = {
        left: left - originX,
        top: top - originY,
        maxWidth: Math.max(0, right - left),
        maxHeight: Math.max(0, bottom - top),
        selection: target.terminal.getSelection(),
        target,
      }
      menu.value = context
      await nextTick()
      const element = menuElement.value
      if (menu.value !== context || !element) return
      const size = element.getBoundingClientRect()
      menu.value = {
        ...context,
        left: Math.max(left, Math.min(event.clientX, right - size.width)) - originX,
        top: Math.max(top, Math.min(event.clientY, bottom - size.height)) - originY,
      }
      element
        .querySelector<HTMLElement>('button:not(:disabled)')
        ?.focus({ preventScroll: true })
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const isMac = /Mac/i.test(navigator.platform)
      const findModifiers = isMac
        ? event.metaKey && !event.ctrlKey && !event.shiftKey
        : event.ctrlKey && event.shiftKey && !event.metaKey
      if (event.key.toLowerCase() !== 'f' || event.altKey || !findModifiers) return
      event.preventDefault()
      event.stopPropagation()
      void openFind()
    }

    element.addEventListener('contextmenu', onContextMenu, true)
    element.addEventListener('keydown', onKeyDown, true)
    return () => {
      element.removeEventListener('contextmenu', onContextMenu, true)
      element.removeEventListener('keydown', onKeyDown, true)
      if (menu.value?.target === target) closeMenu()
    }
  }

  async function runMenuAction(
    action: 'copy' | 'paste' | 'find' | 'clear',
  ): Promise<void> {
    const context = menu.value
    if (!context) return
    closeMenu(action !== 'find')
    try {
      switch (action) {
        case 'copy':
          await copyTerminalSelection(context.selection)
          break
        case 'paste': {
          const text = await readTerminalClipboard()
          if (text && !disposed && expanded() && active.value === context.target)
            context.target.terminal.paste(text)
          break
        }
        case 'find':
          await openFind()
          break
        case 'clear':
          context.target.terminal.clear()
      }
    } catch (error) {
      console.warn('Terminal action failed:', error)
    }
  }

  onMounted(() => {
    document.addEventListener('pointerdown', closeMenuOutside)
    document.addEventListener('keydown', onMenuKeyDown, true)
  })
  onBeforeUnmount(() => {
    disposed = true
    document.removeEventListener('pointerdown', closeMenuOutside)
    document.removeEventListener('keydown', onMenuKeyDown, true)
    closeMenu()
  })

  return {
    findOpen,
    findBar,
    menu,
    menuElement,
    openFind,
    closeFind,
    closeMenu,
    bindTerminalTools,
    runMenuAction,
  }
}
