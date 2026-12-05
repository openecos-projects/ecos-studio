import { onMounted, onUnmounted, watch } from 'vue'

const glassCards = [
  '.tech-card',
  '.hub-card',
  '.wb-card',
  '.flow-kpi',
  '.flow-step-card',
  '.dashboard-card',
  '.theme-preset-card',
].join(', ')

export function useAmbientSpotlight(motionLevel: () => 'fluid' | 'calm'): void {
  let frame = 0
  let active: HTMLElement | null = null
  let latest: PointerEvent | null = null
  let preference: MediaQueryList | undefined

  function clear(): void {
    cancelAnimationFrame(frame)
    frame = 0
    latest = null
    if (!active) return
    delete active.dataset.spotActive
    active.style.removeProperty('--spot-x')
    active.style.removeProperty('--spot-y')
    active = null
  }

  function render(): void {
    frame = 0
    const event = latest
    latest = null
    if (!event) return
    const hit = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest(glassCards)
    const card = hit instanceof HTMLElement ? hit : null
    if (card !== active) {
      clear()
      active = card
    }
    if (!card) return
    const bounds = card.getBoundingClientRect()
    if (!bounds.width || !bounds.height) return
    // Percentages preserve tracking in scaled views such as the flow DAG.
    card.style.setProperty(
      '--spot-x',
      `${((event.clientX - bounds.left) / bounds.width) * 100}%`,
    )
    card.style.setProperty(
      '--spot-y',
      `${((event.clientY - bounds.top) / bounds.height) * 100}%`,
    )
    card.dataset.spotActive = ''
  }

  function track(event: PointerEvent): void {
    if (event.pointerType === 'touch') return
    latest = event
    if (!frame) frame = requestAnimationFrame(render)
  }

  function sync(): void {
    document.removeEventListener('pointermove', track)
    clear()
    if (motionLevel() === 'fluid' && !preference?.matches) {
      document.addEventListener('pointermove', track, { passive: true })
    }
  }

  watch(motionLevel, sync)
  onMounted(() => {
    preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    preference.addEventListener('change', sync)
    document.documentElement.addEventListener('pointerleave', clear)
    window.addEventListener('blur', clear)
    sync()
  })
  onUnmounted(() => {
    document.removeEventListener('pointermove', track)
    document.documentElement.removeEventListener('pointerleave', clear)
    window.removeEventListener('blur', clear)
    preference?.removeEventListener('change', sync)
    clear()
  })
}
