import { onMounted, onUnmounted, type Ref } from 'vue'

export function useShellModalFocus(initialFocus: Ref<HTMLElement | null>) {
  const previousFocus = document.activeElement
  onMounted(() => initialFocus.value?.focus())
  onUnmounted(() => {
    if (
      previousFocus instanceof HTMLElement &&
      previousFocus.isConnected &&
      document.activeElement === document.body
    )
      previousFocus.focus()
  })

  function trapTab(event: KeyboardEvent): void {
    if (event.key !== 'Tab' || !(event.currentTarget instanceof HTMLElement)) return
    const focusable = event.currentTarget.querySelectorAll<HTMLElement>(
      'button:not(:disabled):not([tabindex="-1"]), input:not(:disabled), [href]',
    )
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (!first) return
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last?.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  return trapTab
}
