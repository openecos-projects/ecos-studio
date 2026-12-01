import { computed, nextTick, ref, watch, type Ref } from 'vue'

const MIN_FLOW_ZOOM = 0.5
const MAX_FLOW_ZOOM = 1.8
const FIT_PADDING = 24

interface CanvasPoint {
  x: number
  y: number
}

interface SelectedNodePan {
  selectedCenter: Readonly<Ref<CanvasPoint | null>>
  stopPanAnimation: () => void
  animatePan: (x: number, y: number) => void
}

export function useCenteredFlowViewport(
  viewport: Ref<HTMLElement | null>,
  graphWidth: Readonly<Ref<number>>,
  graphHeight: Readonly<Ref<number>>,
  zoom: Ref<number>,
  workspaceKey: Readonly<Ref<unknown>>,
  contentReady?: Readonly<Ref<boolean>>,
  selection?: SelectedNodePan,
) {
  const autoFitReady = contentReady ?? ref(false)
  const size = ref({ width: 0, height: 0 })
  const scroll = ref({ x: 0, y: 0 })
  let updateVersion = 0
  let observedElement: HTMLElement | null = null
  let lastCenteredSize = { width: 0, height: 0 }
  let lastMeasuredZoom = zoom.value
  let lastFrameSize = { width: 0, height: 0 }
  let hasAutoFitted = false
  let autoFitWorkspaceKey: unknown
  let autoFitInFlight = false
  let autoFitPending = false
  const surfaceSize = computed(() => ({
    width: graphWidth.value * zoom.value + size.value.width,
    height: graphHeight.value * zoom.value + size.value.height,
  }))
  const canvasOffset = computed(() => ({
    x: (surfaceSize.value.width - graphWidth.value * zoom.value) / 2,
    y: (surfaceSize.value.height - graphHeight.value * zoom.value) / 2,
  }))
  const viewportRect = computed(() => ({
    x: (scroll.value.x - canvasOffset.value.x) / zoom.value,
    y: (scroll.value.y - canvasOffset.value.y) / zoom.value,
    width: size.value.width / zoom.value,
    height: size.value.height / zoom.value,
  }))

  let scrollRafId = 0

  function syncViewportScroll(): void {
    const element = viewport.value
    scroll.value = { x: element?.scrollLeft ?? 0, y: element?.scrollTop ?? 0 }
  }

  function scheduleViewportScrollSync(): void {
    if (typeof requestAnimationFrame !== 'function') {
      syncViewportScroll()
      return
    }
    if (scrollRafId) return
    scrollRafId = requestAnimationFrame(() => {
      scrollRafId = 0
      syncViewportScroll()
    })
  }

  function cancelPendingScrollSync(): void {
    if (!scrollRafId) return
    if (typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(scrollRafId)
    }
    scrollRafId = 0
  }

  function isCenterComfortablyVisible(
    element: HTMLElement,
    center: CanvasPoint,
  ): boolean {
    const viewX = center.x * zoom.value + canvasOffset.value.x - element.scrollLeft
    const viewY = center.y * zoom.value + canvasOffset.value.y - element.scrollTop
    const marginX = Math.min(element.clientWidth * 0.2, 120)
    const marginY = Math.min(element.clientHeight * 0.25, 110)
    return (
      viewX >= marginX &&
      viewX <= element.clientWidth - marginX &&
      viewY >= marginY &&
      viewY <= element.clientHeight - marginY
    )
  }

  function panTo(canvasX: number, canvasY: number, smooth = false): void {
    const element = viewport.value
    if (!element) return
    ++updateVersion
    selection?.stopPanAnimation()
    if (
      element.clientWidth &&
      element.clientHeight &&
      (element.clientWidth !== size.value.width ||
        element.clientHeight !== size.value.height)
    ) {
      size.value = { width: element.clientWidth, height: element.clientHeight }
      lastCenteredSize = { ...size.value }
    }
    const previousLeft = element.scrollLeft
    const previousTop = element.scrollTop
    element.scrollLeft = Math.max(
      0,
      canvasX * zoom.value + canvasOffset.value.x - element.clientWidth / 2,
    )
    element.scrollTop = Math.max(
      0,
      canvasY * zoom.value + canvasOffset.value.y - element.clientHeight / 2,
    )
    syncViewportScroll()
    const x = element.scrollLeft - previousLeft
    const y = element.scrollTop - previousTop
    if (smooth && (x || y)) selection?.animatePan(x, y)
  }

  async function positionCenter(
    element: HTMLElement,
    center: CanvasPoint,
    smooth = false,
  ) {
    const version = ++updateVersion
    if (
      element.clientWidth &&
      element.clientHeight &&
      (element.clientWidth !== size.value.width ||
        element.clientHeight !== size.value.height)
    ) {
      size.value = { width: element.clientWidth, height: element.clientHeight }
      lastCenteredSize = { ...size.value }
    }
    await nextTick()
    if (version !== updateVersion || viewport.value !== element) return
    panTo(center.x, center.y, smooth)
  }

  async function fitToViewport(useSelection = false): Promise<boolean> {
    const element = viewport.value
    if (!element) return false
    measure(element)
    const availableWidth = element.clientWidth - FIT_PADDING * 2
    const availableHeight = element.clientHeight - FIT_PADDING * 2
    if (
      availableWidth <= 0 ||
      availableHeight <= 0 ||
      graphWidth.value <= 0 ||
      graphHeight.value <= 0
    )
      return false

    const rawZoom = Math.min(
      availableWidth / graphWidth.value,
      availableHeight / graphHeight.value,
    )
    const nextZoom = Math.max(
      MIN_FLOW_ZOOM,
      Math.min(MAX_FLOW_ZOOM, Math.floor(rawZoom * 20) / 20),
    )
    zoom.value = nextZoom
    lastMeasuredZoom = nextZoom
    await nextTick()
    if (viewport.value !== element) return false
    const center = useSelection ? selection?.selectedCenter.value : null
    await positionCenter(element, center ?? graphCenter(), Boolean(center))
    return true
  }

  function needsAutoFit(): boolean {
    return (
      autoFitReady.value &&
      (!hasAutoFitted || !Object.is(autoFitWorkspaceKey, workspaceKey.value))
    )
  }

  function scheduleAutoFit(element: HTMLElement): void {
    if (!needsAutoFit()) return
    if (autoFitInFlight) {
      autoFitPending = true
      return
    }
    const key = workspaceKey.value
    autoFitInFlight = true
    void fitToViewport(true)
      .then((fitted) => {
        if (fitted && viewport.value === element && Object.is(key, workspaceKey.value)) {
          autoFitWorkspaceKey = key
          hasAutoFitted = true
        }
      })
      .finally(() => {
        autoFitInFlight = false
        if (autoFitPending) {
          autoFitPending = false
          const current = viewport.value
          if (current) scheduleAutoFit(current)
        }
      })
  }

  function graphCenter(): CanvasPoint {
    return { x: graphWidth.value / 2, y: graphHeight.value / 2 }
  }

  function ensureNodeVisible(
    element: HTMLElement,
    fallback: CanvasPoint,
    smooth = true,
  ): void {
    const center = selection?.selectedCenter.value
    void positionCenter(element, center ?? fallback, smooth && Boolean(center))
  }

  function measure(element: HTMLElement): void {
    const width = element.clientWidth
    const height = element.clientHeight
    const frameSize = { width: element.offsetWidth, height: element.offsetHeight }
    const frameChanged =
      frameSize.width !== lastFrameSize.width || frameSize.height !== lastFrameSize.height
    lastFrameSize = frameSize
    const zoomChanged = zoom.value !== lastMeasuredZoom
    lastMeasuredZoom = zoom.value
    if (!width || !height || (width === size.value.width && height === size.value.height))
      return
    // When widening the viewport (e.g. closing Agent/User Guide), the browser may
    // clamp scrollLeft/scrollTop before the scroll surface grows; keep the pre-clamp scroll.
    const maxScrollLeft =
      element.scrollWidth > 0 ? Math.max(0, element.scrollWidth - width) : Infinity
    const maxScrollTop =
      element.scrollHeight > 0 ? Math.max(0, element.scrollHeight - height) : Infinity
    const effectiveScrollLeft =
      element.scrollLeft >= maxScrollLeft - 1 && scroll.value.x > element.scrollLeft
        ? scroll.value.x
        : element.scrollLeft
    const effectiveScrollTop =
      element.scrollTop >= maxScrollTop - 1 && scroll.value.y > element.scrollTop
        ? scroll.value.y
        : element.scrollTop
    const center =
      size.value.width && size.value.height
        ? {
            x:
              (effectiveScrollLeft + size.value.width / 2 - canvasOffset.value.x) /
              zoom.value,
            y:
              (effectiveScrollTop + size.value.height / 2 - canvasOffset.value.y) /
              zoom.value,
          }
        : graphCenter()
    const sizeChanged = width !== size.value.width || height !== size.value.height
    size.value = { width, height }
    // Zoom owns the scroll anchor when only scrollbar geometry changes.
    if (zoomChanged && !frameChanged) {
      syncViewportScroll()
      return
    }
    if (
      sizeChanged &&
      (width !== lastCenteredSize.width || height !== lastCenteredSize.height)
    ) {
      lastCenteredSize = { width, height }
      if (needsAutoFit()) scheduleAutoFit(element)
      else ensureNodeVisible(element, center, false)
    }
  }

  watch(
    viewport,
    (element, _previous, onCleanup) => {
      if (element === observedElement) return
      ++updateVersion
      lastCenteredSize = { width: 0, height: 0 }
      lastMeasuredZoom = zoom.value
      lastFrameSize = { width: 0, height: 0 }
      if (size.value.width || size.value.height) size.value = { width: 0, height: 0 }
      syncViewportScroll()
      observedElement = element
      if (!element) return
      const resize = () => measure(element)
      const observer =
        typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize)
      observer?.observe(element)
      element.addEventListener('scroll', scheduleViewportScrollSync, { passive: true })
      window.addEventListener('resize', resize)
      resize()
      onCleanup(() => {
        ++updateVersion
        cancelPendingScrollSync()
        observedElement = null
        observer?.disconnect()
        element.removeEventListener('scroll', scheduleViewportScrollSync)
        window.removeEventListener('resize', resize)
      })
    },
    { flush: 'post', immediate: true },
  )

  watch(
    [graphWidth, graphHeight, workspaceKey, autoFitReady],
    ([width, height, key], [prevWidth, prevHeight, prevKey]) => {
      const element = viewport.value
      if (!element || !size.value.width || !size.value.height) return
      if (needsAutoFit()) {
        lastCenteredSize = { width: size.value.width, height: size.value.height }
        scheduleAutoFit(element)
        return
      }
      if (width !== prevWidth || height !== prevHeight || !Object.is(key, prevKey)) {
        lastCenteredSize = { width: size.value.width, height: size.value.height }
        ensureNodeVisible(element, graphCenter())
      }
    },
    { flush: 'post' },
  )

  if (selection) {
    watch(
      selection.selectedCenter,
      (center, previous) => {
        const element = viewport.value
        if (!element) return
        if (!center) {
          ++updateVersion
          selection.stopPanAnimation()
          if (previous && size.value.width && size.value.height) {
            void positionCenter(element, graphCenter(), true)
          }
        } else if (
          size.value.width &&
          size.value.height &&
          (center.x !== previous?.x || center.y !== previous?.y) &&
          !isCenterComfortablyVisible(element, center)
        ) {
          void positionCenter(element, center, true)
        }
      },
      { flush: 'post' },
    )
  }

  return {
    surfaceSize,
    canvasOffset,
    viewportRect,
    fitToViewport,
    panTo: (x: number, y: number) => panTo(x, y),
    syncViewportScroll,
  }
}
